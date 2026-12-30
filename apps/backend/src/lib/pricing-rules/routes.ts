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
const tipPerIp = new FixedWindowLimiter(60_000, 60, 10_000, "cart-tip")
// Callers with no usable address share one bucket with 10x the budget (the search limiter's pattern), so a crowd of
// shoppers behind an unreadable address cannot switch the tip off for everybody; each cart is still limited on its own.
const tipUnknownIp = new FixedWindowLimiter(60_000, 600, 10_000, "cart-tip-unknown")
const tipPerCart = new FixedWindowLimiter(60_000, 20, 10_000, "cart-tip-cart")
const pricingPerIp = new FixedWindowLimiter(60_000, 60, 10_000, "payment-pricing")

export const dealsRoutes: MiddlewareRoute[] = [
  // The cart tip reads the catalog for one cart: limited per client IP.
  { methods: ["GET"], matcher: "/store/carts/:id/tip", middlewares: [rateLimit([
    // A known address has its own budget; an unknown one draws on the large shared bucket. Each cart has its own budget too.
    { limiter: tipPerIp, key: ipKey("cart-tip") },
    { limiter: tipUnknownIp, key: (req) => (ipKey("cart-tip")(req) ? null : "cart-tip:unknown") },
    { limiter: tipPerCart, key: (req) => { const id = String((req as { params?: { id?: string } }).params?.id ?? ""); return id ? `cart-tip-cart:${id.slice(0, 64)}` : "cart-tip-cart:unknown" } },
  ])] },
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
