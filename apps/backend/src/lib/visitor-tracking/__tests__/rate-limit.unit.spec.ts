import { MemoryRateLimitStore } from "../../rate-limit/memory-store"
import { getRateLimitStore } from "../../rate-limit/store"

// These unit assertions advance a supplied clock; Redis uses its own server clock.
jest.mock("../../rate-limit/store", () => ({
  ...jest.requireActual("../../rate-limit/store"),
  getRateLimitStore: jest.fn(() => new (jest.requireActual("../../rate-limit/memory-store").MemoryRateLimitStore)()),
}))
beforeEach(() => jest.mocked(getRateLimitStore).mockReturnValue(new MemoryRateLimitStore()))

import { FixedWindowLimiter } from "../../rate-limit"
import {
  EVENTS_GLOBAL_PER_MINUTE,
  EVENTS_PER_IP_PER_MINUTE,
  eventsGlobalMinute,
  eventsPerIpDay,
  eventsPerIpMinute,
  INGEST_PER_IP,
  INGEST_PER_VISITOR,
  ingestPerIp,
  ingestPerUnknownIp,
  ingestPerVisitor,
  ingestRateLimit,
  rateAddress,
  UNKNOWN_IP_MULTIPLIER,
  WeightedWindow,
} from "../routes"

type Res = { statusCode?: number; headers: Record<string, string>; setHeader: (k: string, v: string) => void; status: (n: number) => Res; json: (b: unknown) => void }
const makeRes = (): Res => {
  const res: Res = {
    headers: {},
    setHeader(k, v) {
      res.headers[k] = v
    },
    status(n) {
      res.statusCode = n
      return res
    },
    json() {},
  }
  return res
}
const reqFor = (ip: string | null, vid = "b".repeat(32)) => ({
  headers: ip ? { "x-real-ip": ip } : {},
  socket: { remoteAddress: ip ?? "127.0.0.1" },
  body: { vid },
})

async function run(req: unknown) {
  const res = makeRes()
  let passed = false
  await ingestRateLimit(req as never, res as never, async () => {
    passed = true
  })
  return { passed, res }
}

describe("visitor tracking: ingest rate limits", () => {
  const clearLocal = (limiter: FixedWindowLimiter) => {
    const local = (limiter as unknown as { local: { entries: Map<string, unknown> } }).local
    local.entries.clear()
    const feature = (limiter as unknown as { feature: string }).feature
    const shared = getRateLimitStore() as unknown as { entries: Map<string, unknown> }
    for (const key of shared.entries.keys()) {
      if (key.startsWith(`rl:${feature}:`)) shared.entries.delete(key)
    }
  }
  beforeEach(() => {
    // Fresh local windows: the limiters are module singletons.
    for (const limiter of [ingestPerIp, ingestPerUnknownIp, ingestPerVisitor, eventsPerIpMinute, eventsPerIpDay, eventsGlobalMinute]) {
      clearLocal(limiter)
    }
  })

  it("limits one visitor id even when the address changes", async () => {
    let blockedAt = 0
    for (let i = 1; i <= INGEST_PER_VISITOR + 5; i++) {
      const { passed } = await run(reqFor(`203.0.113.${(i % 200) + 1}`))
      if (!passed && !blockedAt) blockedAt = i
    }
    expect(blockedAt).toBe(INGEST_PER_VISITOR + 1)
  })

  it("limits one client IP across visitor ids and answers 429 with Retry-After", async () => {
    let last = { passed: true, res: makeRes() }
    for (let i = 0; i < INGEST_PER_IP + 1; i++) {
      last = await run(reqFor("198.51.100.7", i.toString(16).padStart(32, "0")))
    }
    expect(last.passed).toBe(false)
    expect(last.res.statusCode).toBe(429)
    expect(Number(last.res.headers["Retry-After"])).toBeGreaterThan(0)
    // Another address is not affected.
    expect((await run(reqFor("198.51.100.8", "c".repeat(32)))).passed).toBe(true)
  })

  it("gives traffic with no usable address one shared bucket with a higher, finite limit", async () => {
    let blockedAt = 0
    for (let i = 1; i <= INGEST_PER_IP * UNKNOWN_IP_MULTIPLIER + 2; i++) {
      const { passed } = await run(reqFor(null, i.toString(16).padStart(32, "0")))
      if (!passed && !blockedAt) blockedAt = i
    }
    expect(blockedAt).toBe(INGEST_PER_IP * UNKNOWN_IP_MULTIPLIER + 1)
  })

  it("uses a fixed window (a new window allows traffic again)", async () => {
    const limiter = new FixedWindowLimiter(1000, 1)
    expect((await limiter.hit("k", 0)).allowed).toBe(true)
    expect((await limiter.hit("k", 10)).allowed).toBe(false)
    expect((await limiter.hit("k", 1500)).allowed).toBe(true)
  })

  it("keys IPv6 by its /64 (many addresses of one subscriber share one limit)", async () => {
    expect(rateAddress("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe(rateAddress("2001:db8:1:2:1::9"))
    expect(rateAddress("2001:db8:1:2::1")).toBe("2001:db8:1:2")
    expect(rateAddress("2001:db8:1:3::1")).not.toBe(rateAddress("2001:db8:1:2::1"))
    expect(rateAddress("203.0.113.9")).toBe("203.0.113.9")
    let blockedAt = 0
    for (let i = 1; i <= INGEST_PER_IP + 3; i++) {
      const { passed } = await run(reqFor(`2001:db8:5:6:${i.toString(16)}::1`, i.toString(16).padStart(32, "0")))
      if (!passed && !blockedAt) blockedAt = i
    }
    expect(blockedAt).toBe(INGEST_PER_IP + 1)
  })

  it("caps events per IP per minute, and for everyone, by the size of each batch", async () => {
    const big = (ip: string, vid: string) => ({ ...reqFor(ip, vid), body: { vid, events: Array.from({ length: 25 }, () => ({})) } })
    let blockedAt = 0
    for (let i = 1; i <= 80; i++) {
      // Different visitor ids and a pause between windows of batch counts: only the event budget is in play.
      clearLocal(ingestPerIp)
      const { passed } = await run(big("198.51.100.20", i.toString(16).padStart(32, "0")))
      if (!passed && !blockedAt) blockedAt = i
    }
    expect(blockedAt).toBe(EVENTS_PER_IP_PER_MINUTE / 25 + 1)
    const w = new WeightedWindow(1000, 10)
    expect((await w.take("k", 6, 0)).allowed).toBe(true)
    expect((await w.take("k", 6, 1)).allowed).toBe(false)
    expect((await w.take("k", 6, 2000)).allowed).toBe(true)
    expect(EVENTS_GLOBAL_PER_MINUTE).toBeGreaterThan(EVENTS_PER_IP_PER_MINUTE)
  })
})
