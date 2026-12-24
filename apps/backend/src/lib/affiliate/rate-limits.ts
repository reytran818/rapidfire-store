import { clientIpOf, ipDigest } from "../client-ip"
import { FixedWindowLimiter, rateLimit } from "../rate-limit"

// Public affiliate routes (publishable key only). nginx limits /store/ per IP more loosely; these are the tight ones.
// The storefront calls from its server with the shopper's IP forwarded (client-ip.ts); a caller with no usable IP
// shares the global buckets, so a flood without an address is still capped.
const ipKey = (prefix: string) => (req: unknown) => {
  const ip = clientIpOf(req as never)
  return ip ? `${prefix}:${ipDigest(ip)}` : null
}

const landingPerIp = new FixedWindowLimiter(60_000, 60, 10_000, "affiliate-landing-ip")
const landingGlobal = new FixedWindowLimiter(60_000, 1200, 10_000, "affiliate-landing-global")
const cartPerIp = new FixedWindowLimiter(60_000, 40, 10_000, "affiliate-cart-ip")
const cartGlobal = new FixedWindowLimiter(60_000, 1200, 10_000, "affiliate-cart-global")
const applyPerIp = new FixedWindowLimiter(60 * 60_000, 5, 10_000, "affiliate-apply-ip", "closed")
const applyGlobal = new FixedWindowLimiter(60 * 60_000, 60, 10_000, "affiliate-apply-global", "closed")

export const affiliateRoutes = [
  {
    method: ["POST" as const],
    matcher: "/store/affiliates/landing",
    middlewares: [
      rateLimit([
        { limiter: landingPerIp, key: ipKey("aff-landing") },
        { limiter: landingGlobal, key: () => "all" },
      ]),
    ],
  },
  {
    method: ["POST" as const],
    matcher: "/store/affiliates/cart",
    middlewares: [
      rateLimit([
        { limiter: cartPerIp, key: ipKey("aff-cart") },
        { limiter: cartGlobal, key: () => "all" },
      ]),
    ],
  },
  {
    method: ["POST" as const],
    matcher: "/store/affiliates/apply",
    middlewares: [
      rateLimit(
        [
          { limiter: applyPerIp, key: ipKey("aff-apply") },
          { limiter: applyGlobal, key: () => "all" },
        ],
        "Too many applications. Please try again later."
      ),
    ],
  },
]
