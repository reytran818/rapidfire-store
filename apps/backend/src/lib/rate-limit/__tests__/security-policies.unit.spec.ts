import { affiliateRoutes } from "../../affiliate/rate-limits"
import { reviewRoutes } from "../../reviews/routes"
import { MemoryRateLimitStore } from "../memory-store"
import { TOO_MANY_REQUESTS_MESSAGE } from "../index"
import * as stores from "../store"

jest.mock("../store", () => ({
  ...jest.requireActual("../store"),
  getRateLimitStore: jest.fn(),
}))

const savedUrl = process.env.REDIS_URL
let store: MemoryRateLimitStore

beforeEach(() => {
  store = new MemoryRateLimitStore()
  const getStore = stores.getRateLimitStore as jest.Mock
  getStore.mockReturnValue(store)
  process.env.REDIS_URL = "redis://example.com"
  jest.spyOn(console, "warn").mockImplementation(() => undefined)
})

afterEach(() => {
  if (savedUrl === undefined) delete process.env.REDIS_URL
  else process.env.REDIS_URL = savedUrl
  jest.restoreAllMocks()
})

const applyMessage = "Too many applications. Please try again later."
const writeMessage = "You are posting too quickly. Please try again later."
const securityCases = [
  { routes: affiliateRoutes, matcher: "/store/affiliates/apply", feature: "affiliate-apply-ip", retry: "3600", message: applyMessage },
  { routes: affiliateRoutes, matcher: "/store/affiliates/apply", feature: "affiliate-apply-global", retry: "3600", message: applyMessage },
  { routes: reviewRoutes, matcher: "/store/reviews", feature: "reviews-write-customer", retry: "600", message: writeMessage },
  { routes: reviewRoutes, matcher: "/store/reviews", feature: "reviews-write-ip", retry: "600", message: writeMessage },
  { routes: reviewRoutes, matcher: "/store/reviews", feature: "reviews-write-global", retry: "3600", message: writeMessage },
  { routes: reviewRoutes, matcher: "/store/reviews/:id/report", feature: "reviews-report-ip", retry: "600", message: TOO_MANY_REQUESTS_MESSAGE },
  { routes: reviewRoutes, matcher: "/store/reviews/:id/report", feature: "reviews-report-global", retry: "3600", message: TOO_MANY_REQUESTS_MESSAGE },
]

async function call(routes: typeof affiliateRoutes | typeof reviewRoutes, matcher: string, req: unknown) {
  const route = routes.find((r) => r.matcher === matcher && r.method.includes("POST" as never))!
  const middleware = route.middlewares[route.middlewares.length - 1]
  const res = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  await middleware(req as never, res as never, next)
  return { res, next }
}

it.each(securityCases)("fails closed for $feature and preserves its denial response", async ({ routes, matcher, feature, retry, message }) => {
  // Let preceding rules pass so each security policy is exercised independently.
  const take = jest.spyOn(store, "take").mockImplementation(async (key) => {
    if (key.startsWith(`rl:${feature}:`)) throw new Error("unavailable")
    return { allowed: true, count: 1, retryAfterMs: 0 }
  })
  const { res, next } = await call(routes, matcher, {
    headers: { "x-real-ip": "203.0.113.1" },
    auth_context: { actor_id: "customer_test" },
  })
  expect(take).toHaveBeenCalledWith(expect.stringContaining(`rl:${feature}:`), expect.any(Number), expect.any(Number), 1, expect.any(Number))
  expect(next).not.toHaveBeenCalled()
  expect(res.status).toHaveBeenCalledWith(429)
  expect(res.setHeader).toHaveBeenCalledWith("Retry-After", retry)
  expect(res.json).toHaveBeenCalledWith({ type: "too_many_requests", message })
})

it.each(securityCases.filter((test) => test.feature.endsWith("global")))(
  "fails closed for $feature even without a usable IP or customer",
  async ({ routes, matcher, retry, message }) => {
    jest.spyOn(store, "take").mockRejectedValue(new Error("unavailable"))
    const { res, next } = await call(routes, matcher, { headers: {} })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.setHeader).toHaveBeenCalledWith("Retry-After", retry)
    expect(res.json).toHaveBeenCalledWith({ type: "too_many_requests", message })
  }
)
