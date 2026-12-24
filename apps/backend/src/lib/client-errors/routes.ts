import { clientIpOf, ipDigest } from "../client-ip"
import { FixedWindowLimiter, rateLimit } from "../rate-limit"

// Beacon sink: tight per-IP and overall caps. A caller with no usable IP shares the overall bucket.
const perIp = new FixedWindowLimiter(60_000, 10, 10_000, "client-errors-ip")
const overall = new FixedWindowLimiter(60_000, 120, 10_000, "client-errors-global")

export const clientErrorRoutes = [
  {
    method: ["POST" as const],
    matcher: "/store/client-errors",
    bodyParser: { sizeLimit: "8kb" },
    middlewares: [
      rateLimit([
        {
          limiter: perIp,
          key: (req) => {
            const ip = clientIpOf(req as never)
            return ip ? `ce:${ipDigest(ip)}` : null
          },
        },
        { limiter: overall, key: () => "all" },
      ]),
    ],
  },
]
