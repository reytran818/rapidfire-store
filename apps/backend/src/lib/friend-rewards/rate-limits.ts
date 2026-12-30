import { clientIpOf, ipDigest } from "../client-ip"
import { FixedWindowLimiter, rateLimit } from "../rate-limit"

export const friendRoutes = ["/store/friend-visit", "/store/customers/me/friends"].map((matcher, i) => ({
  matcher,
  method: ["POST" as const, "GET" as const],
  bodyParser: { sizeLimit: "1kb" },
  middlewares: [rateLimit([
    { limiter: new FixedWindowLimiter(60000, 30, 10000, "friends-ip-" + i, "closed"), key: req => {
      const ip = clientIpOf(req)
      return ip ? ipDigest(ip) : null
    } },
    { limiter: new FixedWindowLimiter(60000, 600, 10000, "friends-global-" + i, "closed"), key: () => "all" },
  ])],
}))
