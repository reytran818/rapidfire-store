import { MemoryRateLimitStore } from "../../rate-limit/memory-store"
import type { AiParse } from "../ai-parse"
import { getCachedParse, parseCacheKey, PARSE_TTL_SEC, setCachedParse } from "../parse-cache"
import { callerOf, limiterKey } from "../http"
import { allowModelCall, hit, limitsFor, loadLimits } from "../rate-limit"
import { MemoryStore, RedisBackedStore } from "../store"
import { emptyFilters } from "../types"

describe("MemoryStore", () => {
  it("expires entries and evicts the least recently used", async () => {
    let now = 1_000
    const store = new MemoryStore(3, () => now)
    await store.set("a", "1", 10)
    await store.set("b", "2", 10)
    await store.set("c", "3", 10)
    expect(await store.get("a")).toBe("1") // a is now the most recent
    await store.set("d", "4", 10) // evicts b
    expect(await store.get("b")).toBeNull()
    expect(await store.get("a")).toBe("1")
    now += 11_000
    expect(await store.get("a")).toBeNull()
  })


})

describe("RedisBackedStore", () => {
  function fakeRedis() {
    const data = new Map<string, string>()
    const ttl: Record<string, number> = {}
    const client = {
      get: async (k: string) => data.get(k) ?? null,
      set: async (k: string, v: string, _m: "EX", t: number) => {
        data.set(k, v)
        ttl[k] = t
      },
      on: () => undefined,
    }
    return { data, ttl, client }
  }

  it("stores under a prefix with a ttl", async () => {
    const r = fakeRedis()
    const store = new RedisBackedStore("redis://x", async () => r.client)
    await store.set("parse:1", "v", 86400)
    expect(r.data.get("smartsearch:parse:1")).toBe("v")
    expect(r.ttl["smartsearch:parse:1"]).toBe(86400)
    expect(await store.get("parse:1")).toBe("v")
  })

  it("falls back to memory when Redis is unreachable", async () => {
    const store = new RedisBackedStore("redis://x", async () => {
      throw new Error("ECONNREFUSED")
    })
    await store.set("k", "v", 60)
    expect(await store.get("k")).toBe("v")
  })

  it("falls back to memory when a Redis command fails", async () => {
    const r = fakeRedis()
    const broken = { ...r.client, get: async () => { throw new Error("timeout") } }
    const store = new RedisBackedStore("redis://x", async () => broken)
    await store.set("k", "v", 60) // goes to redis
    expect(await store.get("k")).toBeNull() // redis failed, memory has nothing yet
    await store.set("k2", "v2", 60) // redis is now marked down: memory
    expect(await store.get("k2")).toBe("v2")
  })
})

describe("parse cache", () => {
  const parse: AiParse = { filters: { ...emptyFilters(), categories: ["flower"] }, similar_name: null, cheaper: false, unmapped: [], dropped: [] }

  it("keys on query, vocabulary version and model", () => {
    const a = parseCacheKey("indica", "v1", "claude-opus-5-5")
    expect(a).toBe(parseCacheKey("indica", "v1", "claude-opus-5-5"))
    expect(a).not.toBe(parseCacheKey("indica", "v2", "claude-opus-5-5"))
    expect(a).not.toBe(parseCacheKey("indica", "v1", "claude-haiku-4-5"))
    expect(a).not.toBe(parseCacheKey("sativa", "v1", "claude-opus-5-5"))
  })

  it("round-trips a parse for 24 hours and ignores garbage", async () => {
    const store = new MemoryStore()
    const set = jest.spyOn(store, "set")
    await setCachedParse(store, "k", parse)
    expect(set).toHaveBeenCalledWith("k", JSON.stringify(parse), PARSE_TTL_SEC)
    expect(PARSE_TTL_SEC).toBe(86400)
    set.mockRestore()
    await setCachedParse(store, "k", parse)
    expect(await getCachedParse(store, "k")).toEqual(parse)
    await store.set("bad", "{not json", 60)
    expect(await getCachedParse(store, "bad")).toBeNull()
    expect(await getCachedParse(store, "missing")).toBeNull()
  })
})

describe("rate limits", () => {
  it("limits per bucket and id", async () => {
    const store = new MemoryRateLimitStore()
    const results: boolean[] = []
    for (let i = 0; i < 4; i++) results.push((await hit(store, "search", "1.2.3.4", 3)).allowed)
    expect(results).toEqual([true, true, true, false])
    expect((await hit(store, "search", "5.6.7.8", 3)).allowed).toBe(true)
  })

  it("applies a per-IP and a global model budget", async () => {
    const store = new MemoryRateLimitStore()
    const limits = { ...loadLimits({}), ai_per_minute_per_ip: 2, ai_per_minute_global: 3 }
    expect(await allowModelCall(store, "a", limits)).toBe(true)
    expect(await allowModelCall(store, "a", limits)).toBe(true)
    expect(await allowModelCall(store, "a", limits)).toBe(false)
    expect(await allowModelCall(store, "b", limits)).toBe(true)
    expect(await allowModelCall(store, "c", limits)).toBe(false) // global budget of 3 is gone
  })

  it("reads limits from env", () => {
    expect(loadLimits({ SMART_SEARCH_AI_PER_MINUTE: "5" }).ai_per_minute_per_ip).toBe(5)
    expect(loadLimits({ SMART_SEARCH_AI_PER_MINUTE: "junk" }).ai_per_minute_per_ip).toBe(12)
    expect(loadLimits({}).ai_per_minute_global).toBe(60)
  })

  it("gives shared loopback traffic a bigger but finite budget", () => {
    const limits = loadLimits({})
    expect(limitsFor(limits, true)).toEqual(limits)
    const shared = limitsFor(limits, false)
    expect(shared.ai_per_minute_per_ip).toBe(36)
    expect(shared.ai_per_minute_per_ip).toBeLessThan(limits.ai_per_minute_global)
    expect(shared.search_per_minute).toBe(limits.search_per_minute * 10)
    expect(Number.isSafeInteger(shared.ai_per_minute_per_ip)).toBe(true)
  })

  it.each(["search", "suggest"])("keeps %s available if the store breaks", async (bucket) => {
    const broken = { get: async () => null, set: async () => undefined, take: async () => { throw new Error("x") } }
    expect((await hit(broken as never, bucket, "i", 1)).allowed).toBe(true)
  })
})

describe("limiter keys and callers", () => {
  it("keys IPv6 by /64 and leaves IPv4 alone", () => {
    expect(limiterKey("203.0.113.5")).toBe("203.0.113.5")
    expect(limiterKey("::ffff:203.0.113.5")).toBe("203.0.113.5")
    const a = limiterKey("2001:db8:abcd:12:1111:2222:3333:4444")
    expect(a).toBe("2001:db8:abcd:12::/64")
    expect(limiterKey("2001:DB8:abcd:12::1")).toBe(a)
    expect(limiterKey("2001:db8:abcd:12:ffff:ffff:ffff:ffff")).toBe(a)
    expect(limiterKey("2001:db8:abcd:13::1")).not.toBe(a)
    expect(limiterKey("2001:db8::1")).toBe("2001:db8:0:0::/64")
    expect(limiterKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64")
  })

  it("trusts a forwarded shopper address only from a loopback peer", () => {
    const headers = { "x-forwarded-for": "198.51.100.9" }
    expect(callerOf({ socket: { remoteAddress: "127.0.0.1" }, headers })).toEqual({ key: "198.51.100.9", attributed: true })
    expect(callerOf({ socket: { remoteAddress: "::1" }, headers: { "x-forwarded-for": "2001:db8:1:2:3:4:5:6" } })).toEqual({
      key: "2001:db8:1:2::/64",
      attributed: true,
    })
    // a public peer cannot pick its own key
    expect(callerOf({ socket: { remoteAddress: "203.0.113.50" }, headers })).toEqual({ key: "203.0.113.50", attributed: true })
  })

  it("uses the last forwarded entry (earlier ones can be forged) and skips loopback hops", () => {
    expect(
      callerOf({ socket: { remoteAddress: "127.0.0.1" }, headers: { "x-forwarded-for": "1.1.1.1, 198.51.100.9" } }).key
    ).toBe("198.51.100.9")
  })

  it("puts loopback traffic without a usable address in one shared bucket", () => {
    expect(callerOf({ socket: { remoteAddress: "127.0.0.1" }, headers: {} })).toEqual({ key: "loopback", attributed: false })
    expect(callerOf({ socket: { remoteAddress: "::ffff:127.0.0.1" }, headers: { "x-forwarded-for": "10.0.0.4" } })).toEqual({
      key: "loopback",
      attributed: false,
    })
    expect(callerOf({ headers: {} })).toEqual({ key: "loopback", attributed: false })
  })
})

describe("paid model outage budgets", () => {
  afterEach(() => jest.restoreAllMocks())
  it.each(["ai-ip", "ai-all"])("bounds %s during outages and recovery without resetting admission", async (bucket) => {
    jest.spyOn(Date, "now").mockReturnValue(120_000)
    jest.spyOn(console, "warn").mockImplementation(() => undefined)
    const store = new MemoryRateLimitStore()
    const original = store.take.bind(store)
    const take = jest.spyOn(store, "take").mockImplementation(async (key, ...args) => {
      if (key.startsWith(`rl:smart-search-${bucket}:`)) throw new Error("unavailable")
      return original(key, ...args)
    })
    const limits = { ...loadLimits({}), ai_per_minute_per_ip: 2, ai_per_minute_global: 3 }
    const callers = bucket === "ai-ip" ? ["a", "a", "a", "a"] : ["a", "b", "c", "d"]
    const admitted = await Promise.all(callers.map((ip) => allowModelCall(store, ip, limits)))
    expect(admitted.filter(Boolean)).toHaveLength(bucket === "ai-ip" ? 2 : 3)
    take.mockImplementation(original)
    expect(await allowModelCall(store, bucket === "ai-ip" ? "a" : "e", limits)).toBe(false)
    jest.spyOn(Date, "now").mockReturnValue(180_000)
    expect(await allowModelCall(store, "a", limits)).toBe(true)
  })
})


describe("model budget continuity", () => {
  afterEach(() => jest.restoreAllMocks())

  it.each([true, false])("retains the default caller budget during an outage (attributed=%s)", async (attributed) => {
    jest.spyOn(Date, "now").mockReturnValue(120_000)
    jest.spyOn(console, "warn").mockImplementation(() => undefined)
    const store = new MemoryRateLimitStore()
    jest.spyOn(store, "take").mockRejectedValue(new Error("unavailable"))
    const limits = limitsFor(loadLimits({}), attributed)
    const decisions = await Promise.all(Array.from({ length: limits.ai_per_minute_per_ip + 1 }, () => allowModelCall(store, "caller", limits)))
    expect(decisions.filter(Boolean)).toHaveLength(attributed ? 12 : 36)
    expect(decisions[decisions.length - 1]).toBe(false)
  })

  it("retains the default global budget across concurrent callers during an outage", async () => {
    jest.spyOn(Date, "now").mockReturnValue(120_000)
    jest.spyOn(console, "warn").mockImplementation(() => undefined)
    const store = new MemoryRateLimitStore()
    jest.spyOn(store, "take").mockRejectedValue(new Error("unavailable"))
    const decisions = await Promise.all(Array.from({ length: 61 }, (_, i) => allowModelCall(store, `caller-${i}`, loadLimits({}))))
    expect(decisions.filter(Boolean)).toHaveLength(60)
  })

  it.each(["ai-ip", "ai-all"])("counts healthy %s admission before failure and refuses shared denial after recovery", async (bucket) => {
    const now = jest.spyOn(Date, "now").mockReturnValue(120_000)
    jest.spyOn(console, "warn").mockImplementation(() => undefined)
    const store = new MemoryRateLimitStore()
    expect((await hit(store, bucket, "caller", 2)).allowed).toBe(true)
    const take = jest.spyOn(store, "take").mockRejectedValue(new Error("unavailable"))
    expect((await hit(store, bucket, "caller", 2)).allowed).toBe(true)
    expect((await hit(store, bucket, "caller", 2)).allowed).toBe(false)
    now.mockReturnValue(180_000)
    take.mockResolvedValue({ allowed: false, count: 2, retryAfterMs: 1000 })
    expect((await hit(store, bucket, "caller", 2)).allowed).toBe(false)
    now.mockReturnValue(240_000)
    take.mockRestore()
    expect((await hit(store, bucket, "caller", 2)).allowed).toBe(true)
  })
})
