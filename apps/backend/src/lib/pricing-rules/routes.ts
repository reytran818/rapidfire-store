import { validateAndTransformBody, type MiddlewareRoute } from "@medusajs/framework/http"
import { PaymentPricingSchema } from "../../api/store/carts/[id]/payment-pricing/validators"
import { AddBundleSchema } from "../../api/store/carts/[id]/bundles/validators"
import { QuoteSchema } from "../../api/store/deals/[id]/quote/validators"
import { cryptoCartLock } from "../../modules/crypto-payment/lib/cart-lock"
import { settledCartPromotions } from "./promotions-route"
import { guardCryptoRequote, guardNewPaymentSession, guardOctoSwitchStart } from "./pre-money"
import { clientIpOf, ipDigest } from "../client-ip"
import { FixedWindowLimiter, rateLimit } from "../rate-limit"

// Middleware entries for the Deals & fees routes, spread into src/api/middlewares.ts as `...dealsRoutes`.

const ipKey = (prefix: string) => (req: unknown) => {
  const ip = clientIpOf(req as never)
  return ip ? `${prefix}:${ipDigest(ip)}` : null
}

const quotePerIp = new FixedWindowLimiter(60_000, 60, 10_000, "deal-quote")
const builderPerIp = new FixedWindowLimiter(60_000, 60, 10_000, "deal-products")
const bundlePerIp = new FixedWindowLimiter(60_000, 30, 10_000, "bundle-add")
const pricingPerIp = new FixedWindowLimiter(60_000, 60, 10_000, "payment-pricing")

export const dealsRoutes: MiddlewareRoute[] = [
  // BEFORE money can move: refuse a stale price while nothing has been paid (see pre-money.ts). The order of these
  // middlewares relative to the crypto cart lock does not matter: both only refuse.
  { methods: ["POST"], matcher: "/store/payment-collections/:id/payment-sessions", middlewares: [guardNewPaymentSession] },
  { methods: ["POST"], matcher: "/store/crypto/payment-sessions/:id/select", middlewares: [guardCryptoRequote] },
  // The core promotions route skips the cart-settle step; this one goes through updateCartWorkflow (promotions-route.ts).
  { methods: ["POST", "DELETE"], matcher: "/store/carts/:id/promotions", middlewares: [cryptoCartLock, settledCartPromotions] },
  { methods: ["POST"], matcher: "/store/octocart/review", middlewares: [guardOctoSwitchStart] },
  { methods: ["POST"], matcher: "/store/octocart/payment-session", middlewares: [guardOctoSwitchStart] },
  // Choosing a payment method changes the cart total: refused while a crypto payment is being confirmed.
  {
    methods: ["POST"],
    matcher: "/store/carts/:id/payment-pricing",
    middlewares: [
      rateLimit([{ limiter: pricingPerIp, key: ipKey("pay-pricing") }]),
      cryptoCartLock,
      validateAndTransformBody(PaymentPricingSchema),
    ],
  },
  {
    methods: ["POST"],
    matcher: "/store/carts/:id/bundles",
    middlewares: [
      rateLimit([{ limiter: bundlePerIp, key: ipKey("bundle-add") }]),
      cryptoCartLock,
      validateAndTransformBody(AddBundleSchema),
    ],
  },
  { methods: ["DELETE"], matcher: "/store/carts/:id/bundles/:instance_id", middlewares: [cryptoCartLock] },
  // The builder's product list reads the catalog with prices and stock: limited per client IP.
  {
    methods: ["GET"],
    matcher: "/store/deals/:id/products",
    middlewares: [rateLimit([{ limiter: builderPerIp, key: ipKey("deal-products") }])],
  },
  {
    methods: ["POST"],
    matcher: "/store/deals/:id/quote",
    middlewares: [rateLimit([{ limiter: quotePerIp, key: ipKey("deal-quote") }]), validateAndTransformBody(QuoteSchema)],
  },
]
