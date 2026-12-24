import { MemoryRateLimitStore } from "../memory-store"
import { RedisRateLimitStore } from "../redis-store"
import { FixedWindowLimiter } from "../index"

describe("shared limiter", () => {
  it("admits only the maximum across concurrent consumers of one store", async () => {
    const store = new MemoryRateLimitStore()
    const a = new FixedWindowLimiter(1000, 7, 100, "parallel", "open", store)
    const b = new FixedWindowLimiter(1000, 7, 100, "parallel", "open", store)
    const results = await Promise.all(Array.from({ length: 100 }, (_, i) => (i % 2 ? a : b).hit("key", 0)))
    expect(results.filter((r) => r.allowed)).toHaveLength(7)
    expect((await a.hit("key", 999)).retryAfterMs).toBe(1)
    expect((await b.hit("key", 1000)).allowed).toBe(true)
  })

  it("does not charge denied weighted hits or extend their window", async () => {
    const store = new MemoryRateLimitStore()
    expect(await store.take("rl:weighted:key", 1000, 10, 6, 0)).toMatchObject({ allowed: true, count: 6 })
    expect(await store.take("rl:weighted:key", 1000, 10, 6, 500)).toMatchObject({ allowed: false, retryAfterMs: 500 })
    expect(await store.take("rl:weighted:key", 1000, 10, 4, 900)).toMatchObject({ allowed: true, count: 10 })
    expect(await store.take("rl:weighted:key", 1000, 10, 10, 1000)).toMatchObject({ allowed: true })
  })

  it("bounds fallback counters under distinct-key floods", async () => {
    const store = new MemoryRateLimitStore(2)
    await store.take("rl:bounded:a", 1000, 1, 1, 0)
    await store.take("rl:bounded:b", 1000, 1, 1, 0)
    await store.take("rl:bounded:c", 1000, 1, 1, 0)
    expect((await store.take("rl:bounded:b", 1000, 1, 1, 0)).allowed).toBe(false)
    expect((await store.take("rl:bounded:a", 1000, 1, 1, 0)).allowed).toBe(true)
  })

  it("expires shared values and individual session memberships", async () => {
    const store = new MemoryRateLimitStore()
    await store.set("rl:checkout:cart", "digest", 1000, 0)
    expect(await store.get("rl:checkout:cart", 999)).toBe("digest")
    expect(await store.get("rl:checkout:cart", 1000)).toBeNull()
    await store.record("rl:awaiting:ip", "s1", 1000, 0)
    await store.record("rl:awaiting:ip", "s2", 1000, 500)
    expect(await store.members("rl:awaiting:ip", 1000, 1001)).toEqual(["s2"])
  })

  it.each(["open", "closed"] as const)("fails %s and logs no private key or error", async (policy) => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined)
    const store = new RedisRateLimitStore(async () => { throw new Error("private connection details") })
    const limiter = new FixedWindowLimiter(1000, 1, 100, "failure", policy, store)
    expect((await limiter.hit("private-key")).allowed).toBe(policy === "open")
    expect(warn).toHaveBeenCalledWith("[rate-limit] failure store unavailable; fail-" + policy)
    warn.mockRestore()
  })

  it("survives a command failure with the same policy", async () => {
    const store = new RedisRateLimitStore(async () => ({ eval: async () => { throw new Error("timeout") } } as never))
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined)
    expect((await new FixedWindowLimiter(1000, 1, 100, "command", "open", store).hit("key")).allowed).toBe(true)
    warn.mockRestore()
  })
})

describe("Redis store protocol", () => {
  it("maps atomic Redis replies and passes the expiry with the admission", async () => {
    const evalScript = jest.fn().mockResolvedValueOnce([1, 3, 1000]).mockResolvedValueOnce([0, 3, 250])
    const store = new RedisRateLimitStore(async () => ({ eval: evalScript } as never))
    expect(await store.take("rl:protocol:key", 1000, 3, 1)).toEqual({ allowed: true, count: 3, retryAfterMs: 0 })
    expect(await store.take("rl:protocol:key", 1000, 3, 1)).toEqual({ allowed: false, count: 3, retryAfterMs: 250 })
    expect(evalScript).toHaveBeenCalledWith(expect.any(String), 1, "rl:protocol:key", 1000, 3, 1)
  })

  it("rejects malformed Redis replies rather than trusting an invalid admission", async () => {
    const store = new RedisRateLimitStore(async () => ({ eval: async () => null } as never))
    await expect(store.take("rl:protocol:key", 1000, 3, 1)).rejects.toThrow("rate limit store unavailable")
  })
})

it("denies new callers at fallback capacity without evicting active model budgets", async () => {
  const store = new MemoryRateLimitStore(2, "deny")
  expect((await store.take("a", 1000, 1, 1, 0)).allowed).toBe(true)
  expect((await store.take("b", 1000, 1, 1, 0)).allowed).toBe(true)
  expect((await store.take("c", 1000, 1, 1, 1)).allowed).toBe(false)
  expect((await store.take("a", 1000, 1, 1, 1)).allowed).toBe(false)
  expect((await store.take("c", 1000, 1, 1, 1000)).allowed).toBe(true)
})
