import { authenticate } from "@medusajs/framework/http"
import { clientIpOf, ipDigest } from "../client-ip"
import { rateAddress } from "./ip"
import { FixedWindowLimiter, rateLimit } from "../rate-limit"

// Review routes: who may call them and how fast. The signed-in customer comes from the auth context (cookie JWT
// forwarded as a bearer by the storefront server), never from the request body. Limits are shared via Redis;
// writes and reports fail closed during Redis outages. Database uniqueness (one review per
// customer per product) and the unpublished-review cap are additional protections.
const ipKey = (prefix: string) => (req: unknown) => {
  const ip = clientIpOf(req as never)
  return ip ? `${prefix}:${ipDigest(rateAddress(ip))}` : null
}
const customerKey = (prefix: string) => (req: unknown) => {
  const id = (req as { auth_context?: { actor_id?: string } }).auth_context?.actor_id
  return id ? `${prefix}:${id}` : null
}

const readPerIp = new FixedWindowLimiter(60_000, 120, 10_000, "reviews-read")
const writePerCustomer = new FixedWindowLimiter(10 * 60_000, 5, 10_000, "reviews-write-customer", "closed")
const writePerIp = new FixedWindowLimiter(10 * 60_000, 15, 10_000, "reviews-write-ip", "closed")
const writeOverall = new FixedWindowLimiter(60 * 60_000, 300, 10_000, "reviews-write-global", "closed")
const reportPerIp = new FixedWindowLimiter(10 * 60_000, 20, 10_000, "reviews-report-ip", "closed")
const reportOverall = new FixedWindowLimiter(60 * 60_000, 600, 10_000, "reviews-report-global", "closed")
const eligibilityPerCustomer = new FixedWindowLimiter(60_000, 30, 10_000, "reviews-eligibility")

export const reviewRoutes = [
  {
    method: ["GET" as const],
    matcher: "/store/reviews",
    middlewares: [rateLimit([{ limiter: readPerIp, key: ipKey("rev-read") }])],
  },
  {
    method: ["GET" as const],
    matcher: "/store/reviews/eligibility",
    middlewares: [
      authenticate("customer", ["session", "bearer"]),
      rateLimit([{ limiter: eligibilityPerCustomer, key: customerKey("rev-elig") }]),
    ],
  },
  {
    method: ["POST" as const],
    matcher: "/store/reviews",
    middlewares: [
      authenticate("customer", ["session", "bearer"]),
      rateLimit(
        [
          { limiter: writePerCustomer, key: customerKey("rev-write") },
          { limiter: writePerIp, key: ipKey("rev-write-ip") },
          { limiter: writeOverall, key: () => "all" },
        ],
        "You are posting too quickly. Please try again later."
      ),
    ],
  },
  {
    method: ["POST" as const],
    matcher: "/store/reviews/:id/report",
    middlewares: [
      authenticate("customer", ["session", "bearer"], { allowUnauthenticated: true }),
      rateLimit([
        { limiter: reportPerIp, key: ipKey("rev-report") },
        { limiter: reportOverall, key: () => "all" },
      ]),
    ],
  },
]
