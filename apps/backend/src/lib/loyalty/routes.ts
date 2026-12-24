import { guardCreditNewSession, guardCreditRequote, guardCreditCardStart } from "./before-payment"
import { authenticate } from "@medusajs/framework/http"
import { cryptoCartLock } from "../../modules/crypto-payment/lib/cart-lock"
import { clientIpOf, ipDigest } from "../client-ip"
import { FixedWindowLimiter, rateLimit } from "../rate-limit"

// Store routes of the rewards programme. Spread into src/api/middlewares.ts.
// Store credit on a cart is changed only by a signed-in customer; reads also work signed out (cash-back preview).
// The write routes are refused while a crypto payment on the cart is being confirmed (cart lock), and are rate limited.
const ipKey = (prefix: string) => (req: unknown) => {
  const ip = clientIpOf(req as never)
  return ip ? `${prefix}:${ipDigest(ip)}` : null
}
const readsPerIp = new FixedWindowLimiter(60_000, 120, 10_000, "loyalty-read")
const writesPerIp = new FixedWindowLimiter(60_000, 30, 10_000, "loyalty-write-ip")
const writesPerCart = new FixedWindowLimiter(60_000, 20, 10_000, "loyalty-write-cart")

export const loyaltyStoreRoutes = [
  // Validate redemption before prices become an exact quote or a charge.
  { methods: ["POST" as const], matcher: "/store/payment-collections/:id/payment-sessions", middlewares: [guardCreditNewSession] },
  { methods: ["POST" as const], matcher: "/store/crypto/payment-sessions/:id/select", middlewares: [guardCreditRequote] },
  { methods: ["POST" as const], matcher: "/store/octocart/review", middlewares: [guardCreditCardStart] },
  { methods: ["POST" as const], matcher: "/store/octocart/payment-session", middlewares: [guardCreditCardStart] },
  {
    method: ["GET" as const],
    matcher: "/store/carts/:id/store-credit",
    middlewares: [
      authenticate("customer", ["session", "bearer"], { allowUnauthenticated: true }),
      rateLimit([{ limiter: readsPerIp, key: ipKey("loy-read") }]),
    ],
  },
  {
    method: ["POST" as const, "DELETE" as const],
    matcher: "/store/carts/:id/store-credit",
    middlewares: [
      authenticate("customer", ["session", "bearer"]),
      rateLimit([
        { limiter: writesPerIp, key: ipKey("loy-write") },
        { limiter: writesPerCart, key: (req) => (req.params?.id ? `cart:${req.params.id}` : null) },
      ]),
      cryptoCartLock,
    ],
  },
]
