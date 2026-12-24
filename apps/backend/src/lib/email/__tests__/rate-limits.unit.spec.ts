import { MemoryRateLimitStore } from "../../rate-limit/memory-store"
import { getRateLimitStore } from "../../rate-limit/store"

// Every unit case starts from isolated counters, regardless of the lane Redis environment.
jest.mock("../../rate-limit/store", () => ({
  ...jest.requireActual("../../rate-limit/store"),
  getRateLimitStore: jest.fn(() => new (jest.requireActual("../../rate-limit/memory-store").MemoryRateLimitStore)()),
}))
beforeEach(() => jest.mocked(getRateLimitStore).mockReturnValue(new MemoryRateLimitStore()))

import { emailLifecycleRoutes } from "../rate-limits"

// Runs the route's rate-limit middleware (the last one in its list) with a fake request.
async function hit(matcher: string, method: string, req: Record<string, unknown>) {
  const route = emailLifecycleRoutes.find((r) => r.matcher === matcher && (r.method as string[]).includes(method))!
  const middleware = route.middlewares[route.middlewares.length - 1] as unknown as (req: unknown, res: unknown, next: () => void) => void
  const out = { status: 200, blocked: false }
  const res = { setHeader: () => undefined, status: (c: number) => ((out.status = c), res), json: () => ((out.blocked = true), undefined) }
  await middleware({ headers: {}, ...req }, res, () => undefined)
  return out
}

const savedSecret = process.env.EMAIL_TOKEN_SECRET
const savedRedis = process.env.REDIS_URL
beforeAll(() => {
  process.env.EMAIL_TOKEN_SECRET = "test-unsubscribe-secret"
  delete process.env.REDIS_URL
})
afterAll(() => {
  if (savedSecret === undefined) delete process.env.EMAIL_TOKEN_SECRET
  else process.env.EMAIL_TOKEN_SECRET = savedSecret
  if (savedRedis === undefined) delete process.env.REDIS_URL
  else process.env.REDIS_URL = savedRedis
})

describe("one-click unsubscribe is never dropped because of the caller's IP", () => {
  const token = (n: number) => `v1.${"a".repeat(30)}${n}.${"b".repeat(20)}`

  it("many different valid-looking tokens from ONE address (a mail provider's pool) all pass", async () => {
    for (let i = 0; i < 200; i++) {
      expect((await hit("/store/email/unsubscribe", "POST", { body: { token: token(i) }, ip: "203.0.113.7" })).blocked).toBe(false)
    }
  })

  it("one token is limited (replay flood), per token", async () => {
    const results = await Promise.all(Array.from({ length: 30 }, () => hit("/store/email/unsubscribe", "POST", { body: { token: token(9999) }, ip: "198.51.100.1" })))
    expect(results.some((r) => r.blocked)).toBe(true)
    expect(results.slice(0, 20).every((r) => !r.blocked)).toBe(true)
  })

  it("the page lookup (GET) is still limited per IP", async () => {
    const results = await Promise.all(Array.from({ length: 80 }, () => hit("/store/email/unsubscribe", "GET", { query: { t: "x" }, ip: "198.51.100.77", headers: { "x-real-ip": "198.51.100.77" } })))
    expect(results.some((r) => r.blocked)).toBe(true)
  })
})
