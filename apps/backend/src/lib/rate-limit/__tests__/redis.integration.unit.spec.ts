import Redis from "ioredis"
import { randomUUID } from "node:crypto"
import { RedisRateLimitStore } from "../redis-store"
import { FixedWindowLimiter } from "../index"

// Explicit opt-in, lane-local Redis only. Never uses REDIS_URL or flushes a database.
const suite = process.env.RUN_RATE_LIMIT_REDIS_TESTS === "1" ? describe : describe.skip
suite("lane Redis integration", () => {
  const clients: Redis[] = []
  const keys: string[] = []
  const key = () => {
    const value = `rl:integration:${randomUUID()}`
    keys.push(value)
    return value
  }
  const makeStore = () => new RedisRateLimitStore(async () => {
    const client = new Redis("redis://127.0.0.1:12990/1", { lazyConnect: true, retryStrategy: () => null, connectTimeout: 500 })
    client.on("error", () => undefined)
    clients.push(client)
    await client.connect()
    return client
  })

  afterAll(async () => {
    const client = clients.find((c) => c.status === "ready")
    if (client && keys.length) await client.del(...keys)
    for (const c of clients) c.disconnect()
  })

  it("shares atomic admissions between independent clients and always sets TTL", async () => {
    const a = makeStore()
    const b = makeStore()
    const k = key()
    const results = await Promise.all(Array.from({ length: 100 }, (_, i) => (i % 2 ? a : b).take(k, 60_000, 7, 1)))
    expect(results.filter((r) => r.allowed)).toHaveLength(7)
    expect(await clients[0].pttl(k)).toBeGreaterThan(0)
    expect(await clients[0].get(k)).toBe("7")
  })

  it("expires without a restart and does not extend the TTL on rejection", async () => {
    const store = makeStore()
    const k = key()
    await store.take(k, 1000, 1, 1)
    const client = clients[clients.length - 1]
    await client.pexpire(k, 10_000)
    const before = await client.pttl(k)
    expect((await store.take(k, 1000, 1, 1)).allowed).toBe(false)
    expect(await client.pttl(k)).toBeLessThanOrEqual(before)
    await client.pexpire(k, 0)
    expect((await store.take(k, 1000, 1, 1)).allowed).toBe(true)
  })

  it("keeps weighted counts unchanged when denied and repairs keys without expiry", async () => {
    const store = makeStore()
    const k = key()
    expect((await store.take(k, 60_000, 10, 6)).allowed).toBe(true)
    expect((await store.take(k, 60_000, 10, 6)).allowed).toBe(false)
    expect((await store.take(k, 60_000, 10, 4)).allowed).toBe(true)
    const client = clients[clients.length - 1]
    await client.persist(k)
    expect((await store.take(k, 60_000, 10, 1)).allowed).toBe(false)
    expect(await client.pttl(k)).toBeGreaterThan(0)
  })

  it("shares TTL values and session memberships", async () => {
    const a = makeStore()
    const b = makeStore()
    const valueKey = key()
    const memberKey = key()
    await a.set(valueKey, "digest", 60_000)
    expect(await b.get(valueKey)).toBe("digest")
    await a.record(memberKey, "s1", 60_000)
    await b.record(memberKey, "s2", 60_000)
    expect(await a.members(memberKey, 60_000)).toEqual(["s1", "s2"])
    expect(await clients[clients.length - 1].pttl(memberKey)).toBeGreaterThan(0)
  })

  it("fail-opens a broken connection and fail-closes a security limiter", async () => {
    const store = makeStore()
    const k = key()
    await store.take(k, 1000, 1, 1)
    clients[clients.length - 1].disconnect()
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined)
    expect((await new FixedWindowLimiter(1000, 1, 100, "outage-open", "open", store).hit("x")).allowed).toBe(true)
    expect((await new FixedWindowLimiter(1000, 1, 100, "outage-closed", "closed", store).hit("x")).allowed).toBe(false)
    warn.mockRestore()
  })
})
