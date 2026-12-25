import { createHash } from "node:crypto"
import { POST } from "../../../api/store/client-errors/route"
import { POST as unsubscribe } from "../../../api/store/email/unsubscribe/route"
import { unsubscribeToken } from "../../email/tokens"
import { emailLifecycleRoutes } from "../../email/rate-limits"
import { affiliateRoutes } from "../../affiliate/rate-limits"
import { recordCheckoutClientIp, checkoutIpDigestFor, ipDigest } from "../../client-ip"
import { AwaitingByIp, mayOpenAwaiting } from "../../crypto-awaiting-cap"
import { MemoryRateLimitStore } from "../memory-store"
import * as stores from "../store"

jest.mock("../store", () => ({
  ...jest.requireActual("../store"),
  getRateLimitStore: jest.fn(),
}))

// Force the Redis branch while injecting a local store, without a network client.
let shared: MemoryRateLimitStore
const savedUrl = process.env.REDIS_URL
beforeEach(() => {
  shared = new MemoryRateLimitStore()
  const getStore = stores.getRateLimitStore as jest.Mock
  getStore.mockReturnValue(shared)
  process.env.REDIS_URL = "redis://example.com"
})
afterEach(() => {
  if (savedUrl === undefined) delete process.env.REDIS_URL
  else process.env.REDIS_URL = savedUrl
  jest.restoreAllMocks()
})

async function call(route: { middlewares: unknown[] }, req: unknown) {
  const res = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  const middleware = route.middlewares[route.middlewares.length - 1] as (req: never, res: never, next: never) => Promise<void>
  await middleware(req as never, res as never, next as never)
  return { res, next }
}

it("keeps the global affiliate landing and cart buckets separate", async () => {
  const landing = affiliateRoutes.find((r) => r.matcher.endsWith("/landing"))!
  const cart = affiliateRoutes.find((r) => r.matcher.endsWith("/cart"))!
  for (let i = 0; i < 1200; i++) {
    expect((await call(landing, { headers: {} })).next).toHaveBeenCalledTimes(1)
  }
  expect((await call(landing, { headers: {} })).res.status).toHaveBeenCalledWith(429)
  expect((await call(cart, { headers: {} })).next).toHaveBeenCalledTimes(1)
})

it("fails closed on unsubscribe replay and open on page lookup during an outage", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined)
  jest.spyOn(shared, "take").mockRejectedValue(new Error("private failure"))
  const post = emailLifecycleRoutes.find((r) => r.matcher === "/store/email/unsubscribe" && (r.method as string[]).includes("POST"))!
  const get = emailLifecycleRoutes.find((r) => r.matcher === "/store/email/unsubscribe" && (r.method as string[]).includes("GET"))!
  const blocked = await call(post, { body: { token: "a".repeat(30) }, headers: {} })
  expect(blocked.res.status).toHaveBeenCalledWith(429)
  expect(blocked.res.json).toHaveBeenCalledWith({ type: "too_many_requests", message: "Too many requests. Please wait a minute and try again." })
  expect(blocked.res.setHeader).toHaveBeenCalledWith("Retry-After", "600")
  expect(blocked.next).not.toHaveBeenCalled()
  expect((await call(get, { headers: { "x-real-ip": "203.0.113.1" } })).next).toHaveBeenCalledTimes(1)
  expect(warn.mock.calls.flat().join(" ")).not.toMatch(/private|203\.0\.113|aaaa/)
})

it("records only the checkout digest and never blocks checkout on a store failure", async () => {
  const next = jest.fn()
  await recordCheckoutClientIp({ params: { id: "cart_shared" }, headers: { "x-real-ip": "203.0.113.1" } } as never, {} as never, next)
  expect(await shared.get("rl:checkout-ip:cart_shared")).toBe(ipDigest("203.0.113.1"))
  expect(await checkoutIpDigestFor("cart_shared")).toBe(ipDigest("203.0.113.1"))
  jest.spyOn(shared, "set").mockRejectedValue(new Error("unavailable"))
  jest.spyOn(shared, "get").mockRejectedValue(new Error("unavailable"))
  jest.spyOn(console, "warn").mockImplementation(() => undefined)
  await recordCheckoutClientIp({ params: { id: "cart_shared" } } as never, {} as never, next)
  expect(next).toHaveBeenCalledTimes(2)
  expect(await checkoutIpDigestFor("cart_shared")).toBeNull()
})

it("shares crypto associations across tracker instances and consults ledger status", async () => {
  const a = new AwaitingByIp(1000, shared)
  const b = new AwaitingByIp(1000, shared)
  for (const id of ["s1", "s2", "s3", "s4", "s5"]) await a.record("ip", id, 0)
  const ledger = { listCryptoSessionStates: async () => Array.from({ length: 5 }, () => ({})) } as never
  expect(await mayOpenAwaiting({ tracker: b, ipKey: "ip", sessionId: "new", ledger, now: 1 })).toBe(false)
  expect(await mayOpenAwaiting({ tracker: b, ipKey: "ip", sessionId: "new", ledger, now: 1001 })).toBe(true)
})

it("suppresses client-error duplicates recorded by another worker", async () => {
  const key = createHash("sha256").update("error|controlled error||").digest("hex")
  await shared.take(`rl:client-errors-dedup:${key}`, 60_000, 1, 1)
  const savedReporting = process.env.CLIENT_ERROR_REPORTING
  process.env.CLIENT_ERROR_REPORTING = "true"
  const warn = jest.fn()
  const res = { status: jest.fn().mockReturnThis(), end: jest.fn() }
  try {
    await POST({ body: { message: "controlled error" }, scope: { resolve: () => ({ warn }) } } as never, res as never)
    expect(warn).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(204)
    expect(res.end).toHaveBeenCalledTimes(1)
  } finally {
    if (savedReporting === undefined) delete process.env.CLIENT_ERROR_REPORTING
    else process.env.CLIENT_ERROR_REPORTING = savedReporting
  }
})

it("suppresses a first signed unsubscribe during an outage, then bounds durable replay", async () => {
  const secret = process.env.EMAIL_TOKEN_SECRET
  process.env.EMAIL_TOKEN_SECRET = "test-unsubscribe-secret"
  const pref = { id: "pref_test", email: "subscriber@example.com", marketing: "confirmed" }
  let suppression: unknown = null
  const svc = {
    listEmailPreferences: jest.fn(async () => [pref]),
    listEmailSuppressions: jest.fn(async () => suppression ? [suppression] : []),
    createEmailSuppressions: jest.fn(async (row) => { suppression = row }),
    updateEmailPreferences: jest.fn(async () => undefined),
    execute: async (_key: string, job: () => Promise<unknown>) => job(), // the lock of the address
  }
  const req = { body: { token: unsubscribeToken(pref.id, "test-unsubscribe-secret") }, scope: { resolve: () => svc }, headers: {} }
  const route = emailLifecycleRoutes.find((r) => r.matcher === "/store/email/unsubscribe" && (r.method as string[]).includes("POST"))!
  jest.spyOn(shared, "take").mockRejectedValue(new Error("unavailable"))
  jest.spyOn(console, "warn").mockImplementation(() => undefined)
  try {
    const first = await call(route, req)
    expect(first.next).toHaveBeenCalledTimes(1)
    await unsubscribe(req as never, first.res as never)
    expect(first.res.json).toHaveBeenCalledWith({ ok: true, email: expect.any(String) })
    expect(svc.createEmailSuppressions).toHaveBeenCalledWith(expect.objectContaining({ email: "subscriber@example.com", reason: "unsubscribed" }))
    const replay = await call(route, req)
    expect(replay.next).not.toHaveBeenCalled()
    expect(replay.res.status).toHaveBeenCalledWith(429)
    expect(svc.createEmailSuppressions).toHaveBeenCalledTimes(1)
    // A later double opt-in removes suppression: the same permanent link must work again.
    suppression = null
    expect((await call(route, req)).next).toHaveBeenCalledTimes(1)
  } finally {
    if (secret === undefined) delete process.env.EMAIL_TOKEN_SECRET
    else process.env.EMAIL_TOKEN_SECRET = secret
  }
})

it("keeps crypto association available during an outage and resumes shared membership afterward", async () => {
  jest.spyOn(console, "warn").mockImplementation(() => undefined)
  const tracker = new AwaitingByIp(1000, shared)
  const members = jest.spyOn(shared, "members").mockRejectedValue(new Error("timeout"))
  const record = jest.spyOn(shared, "record").mockRejectedValue(new Error("restarting"))
  expect(await tracker.sessionsFor("test")).toEqual([])
  await expect(tracker.record("test", "session_test")).resolves.toBeUndefined()
  members.mockRestore()
  record.mockRestore()
  await tracker.record("test", "session_test", 0)
  expect(await tracker.sessionsFor("test", 1)).toEqual(["session_test"])
})
