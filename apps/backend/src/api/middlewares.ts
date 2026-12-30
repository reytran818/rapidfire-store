import {
  authenticate,
  configureStoreSearch,
  defineMiddlewares,
  maybeApplyLinkFilter,
  validateAndTransformBody,
} from "@medusajs/framework/http"
import { filterByValidSalesChannels } from "@medusajs/medusa/api/utils/middlewares/products/filter-by-valid-sales-channels"
import { clientIpOf, ipDigest, recordCheckoutClientIp } from "../lib/client-ip"
import { capAwaitingCryptoPerIp } from "../lib/crypto-awaiting-cap"
import { FixedWindowLimiter, rateLimit } from "../lib/rate-limit"
import { uploadPhotoRoutes } from "../lib/upload-photos/routes"
import { allowStrainProfile, publicLabResponse } from "../lib/strain-profile-fields"
import { studioPhotoPublicRoutes } from "../lib/studio-photo-public"
import {
  denyDetachedFulfillment,
  denyFulfillmentWorkflowRun,
  requirePaidBeforeFulfillment,
  requirePaidBeforeShipment,
} from "../modules/cashapp-payment/lib/fulfillment-guard"
import { affiliateRoutes } from "../lib/affiliate/rate-limits"
import { friendRoutes } from "../lib/friend-rewards/rate-limits"
import { loyaltyStoreRoutes } from "../lib/loyalty/routes"
import { clientErrorRoutes } from "../lib/client-errors/routes"
import { dataRequestStoreRoutes } from "../lib/data-requests/routes"
import { reviewRoutes } from "../lib/reviews/routes"
import { cryptoCartLockRoutes } from "../modules/crypto-payment/lib/cart-lock"
import { visitorTrackingRoutes } from "../lib/visitor-tracking/routes"
import { staffRoutes } from "../lib/staff/routes"
import { emailLifecycleRoutes } from "../lib/email/rate-limits"
import { passwordPolicyRoutes } from "../lib/auth/password-policy"
import { inventoryLedgerRoutes } from "../lib/inventory/request-hooks"
import { deliveryRoutes } from "../lib/delivery/routes"
import { dealsRoutes } from "../lib/pricing-rules/routes"
import { forwardCheckoutRoutes } from "../lib/octopay/forward-guard"
import { publicOrderResponse } from "./store/orders/public-response"
import { publicCartResponse } from "./store/carts/public-response"
import { publicMetadataResponse } from "../lib/public-metadata"
import { checkoutProviderResponse } from "../lib/checkout-providers"
import { shopperResponse } from "../lib/shopper-response"
import { AgeVerificationSchema } from "./store/carts/[id]/age-verification/validators"
import {
  authenticateForCustomerCreate,
  blockSocialIdentityCustomerCreate,
} from "./store/social-auth/block-core-create"
import { SocialCompleteSchema, SocialLinkSchema } from "./store/social-auth/validators"
import { lockOrderForCapture, lockOrderForCollectionCapture } from "./admin/payments/capture-lock"

// "I've paid" reports: at most 3 per order per minute and 10 per client IP per
// 10 minutes (on top of the 5-reports-per-order cap in the workflow).
const reportsPerOrder = new FixedWindowLimiter(60_000, 3, 10_000, "cashapp-report-order")
const reportsPerIp = new FixedWindowLimiter(10 * 60_000, 10, 10_000, "cashapp-report-ip")
const cashAppReportRateLimit = rateLimit([
  { limiter: reportsPerOrder, key: (req) => (req.params?.id ? `order:${req.params.id}` : null) },
  {
    limiter: reportsPerIp,
    key: (req) => {
      const ip = clientIpOf(req as never)
      return ip ? `ip:${ipDigest(ip)}` : null
    },
  },
])

// Social sign-in completion and linking: per client IP (nginx limits /store/ more loosely).
const socialAuthPerIp = new FixedWindowLimiter(10 * 60_000, 30, 10_000, "social-auth", "closed")
const socialAuthRateLimit = rateLimit([
  {
    limiter: socialAuthPerIp,
    key: (req) => {
      const ip = clientIpOf(req as never)
      return ip ? `social:${ipDigest(ip)}` : null
    },
  },
])

// The product index declares filterable `status` and `sales_channel_ids`, so
// the route narrows it to published products in the key's sales channels.
export default defineMiddlewares({
  routes: [
    { matcher: "/store/*", middlewares: [shopperResponse] },
    // The password rule on the auth routes is a sentence for the shopper (register, reset and claim).
    { matcher: "/auth/*", middlewares: [shopperResponse] },
    { method: ["GET"], matcher: "/store/payment-providers", middlewares: [checkoutProviderResponse] },
    // Core skips membership when only one channel exists. Restore the validated channel filter before listing.
    {
      method: ["GET"],
      matcher: "/store/products",
      middlewares: [filterByValidSalesChannels(), maybeApplyLinkFilter({
        entryPoint: "product_sales_channel", resourceId: "product_id", filterableField: "sales_channel_id",
      })],
    },
    ...studioPhotoPublicRoutes,
    // Public fulfillment scalars only, including native completion and transfer responses.
    { matcher: "/store/orders*", middlewares: [publicOrderResponse, publicMetadataResponse] },
    { matcher: "/store/carts*", middlewares: [publicOrderResponse, publicCartResponse, publicMetadataResponse] },
    // Product and variant metadata is allow-listed to what the storefront reads (src/lib/public-metadata.ts).
    { method: ["GET"], matcher: "/store/product-variants*", middlewares: [publicMetadataResponse] },
    // Collections, categories, tags and types can expand `products` (and their variants): same allow-list.
    { method: ["GET"], matcher: "/store/collections*", middlewares: [publicMetadataResponse] },
    { method: ["GET"], matcher: "/store/product-categories*", middlewares: [publicMetadataResponse] },
    { method: ["GET"], matcher: "/store/product-tags*", middlewares: [publicMetadataResponse] },
    { method: ["GET"], matcher: "/store/product-types*", middlewares: [publicMetadataResponse] },
    // Social sign-in (Google / Apple), see "Social sign-in" in CLAUDE.md. /complete takes the token a
    // provider callback returned (no customer behind it yet, hence allowUnregistered); /link needs the
    // signed-in customer. Neither reads an email from the request.
    // Core POST /store/customers must not be usable with a social identity (see block-core-create.ts).
    {
      method: ["POST"],
      matcher: "/store/customers",
      middlewares: [authenticateForCustomerCreate, blockSocialIdentityCustomerCreate],
    },
    {
      method: ["POST"],
      matcher: "/store/social-auth/complete",
      middlewares: [
        authenticate("customer", "bearer", { allowUnregistered: true }),
        socialAuthRateLimit,
        validateAndTransformBody(SocialCompleteSchema),
      ],
    },
    {
      method: ["POST"],
      matcher: "/store/social-auth/link",
      middlewares: [
        authenticate("customer", "bearer"),
        socialAuthRateLimit,
        validateAndTransformBody(SocialLinkSchema),
      ],
    },
    {
      method: ["POST"],
      matcher: "/store/carts/:id/age-verification",
      middlewares: [validateAndTransformBody(AgeVerificationSchema)],
    },
    // Records the caller's IP for this cart (server-side, keyed by cart id) so
    // the completeCartWorkflow validate hook can apply the Cash App
    // open-unpaid cap per IP (src/lib/checkout-validation.ts).
    {
      method: ["POST"],
      matcher: "/store/carts/:id/complete",
      middlewares: [recordCheckoutClientIp],
    },
    {
      method: ["POST"],
      matcher: "/store/cashapp/orders/:id/report",
      middlewares: [cashAppReportRateLimit],
    },
    // Caps open unconfirmed crypto submissions per client IP.
    {
      method: ["POST"],
      matcher: "/store/crypto/payment-sessions/:id/submit-tx",
      middlewares: [capAwaitingCryptoPerIp],
    },
    {
      method: ["POST"],
      matcher: "/store/search",
      middlewares: [
        configureStoreSearch({
          allowed_indexes: {
            product: true,
          },
        }),
      ],
    },
    // `fields=*strain_profile` on the store product routes, rewritten to the
    // public fields only (src/lib/strain-profile-fields.ts).
    {
      method: ["GET"],
      matcher: "/store/products*",
      middlewares: [allowStrainProfile, publicLabResponse, publicMetadataResponse],
    },
    // Lab-data import preview posts a whole file as JSON: raise the body limit.
    {
      matcher: "/admin/lab-data/import/preview",
      methods: ["POST"],
      bodyParser: { sizeLimit: "10mb" },
    },
    // Restock-file preview posts a whole file as JSON (gzip/base64): same 10mb limit, this route only.
    {
      matcher: "/admin/inventory-ops/restock/preview",
      methods: ["POST"],
      bodyParser: { sizeLimit: "10mb" },
    },
    // Photos staff upload are made web-ready before they are stored (src/lib/upload-photos).
    ...uploadPhotoRoutes,
    // Inventory ledger: records who changed stock when staff use the core admin screens.
    ...inventoryLedgerRoutes,
    // Locks cart changes and new payment sessions while a crypto payment on
    // the cart is being confirmed (exact-path routes; /complete is never locked).
    ...cryptoCartLockRoutes,
    // Deals & fees: payment-method pricing, mix-and-match bundles, deal quotes (src/lib/pricing-rules/routes.ts).
    ...dealsRoutes,
    // Main Store: what completion would refuse is refused before a cart goes to the main store (src/lib/octopay/forward-guard.ts).
    ...forwardCheckoutRoutes,
    ...deliveryRoutes,
    // Affiliate program: public landing / cart attribution / application routes are rate limited.
    ...affiliateRoutes,
    ...friendRoutes,
    // Rewards: store credit on a cart (signed-in customers; reads also work signed out for the cash-back preview).
    ...loyaltyStoreRoutes,
    // Product reviews (verified purchase, moderated) and the browser error beacon sink.
    ...reviewRoutes,
    ...clientErrorRoutes,
    // Visitor tracking: batched event ingestion and customer link (rate limited, small bodies).
    ...visitorTrackingRoutes,
    // Staff roles + activity log: role check and audit row on every /admin request; failed admin sign-ins are logged.
    ...staffRoutes,
    { method: ["POST"], matcher: "/admin/payments/:id/capture", middlewares: [lockOrderForCapture] },
    { method: ["POST"], matcher: "/admin/payment-collections/:id/mark-as-paid", middlewares: [lockOrderForCollectionCapture] },
    { method: ["POST"], matcher: "/admin/octocart/payments/:id/capture", middlewares: [lockOrderForCapture] },
    ...dataRequestStoreRoutes,
    // Lifecycle email (unsubscribe, confirm, cart restore, preferences): rate limited per client IP.
    ...emailLifecycleRoutes,
    // New passwords: 8 to 128 characters, not blank, not the email (register, and reset/claim through the token route).
    ...passwordPolicyRoutes,
    // No fulfillment, shipment or delivery before the payment is captured. Every route that creates one
    // is listed here; __tests__/fulfillment-routes.unit.spec.ts fails when the installed Medusa adds another.
    {
      method: ["POST"],
      matcher: "/admin/orders/:id/fulfillments",
      middlewares: [requirePaidBeforeFulfillment],
    },
    {
      method: ["POST"],
      matcher: "/admin/orders/:id/fulfillments/:fulfillment_id/shipments",
      middlewares: [requirePaidBeforeFulfillment],
    },
    {
      method: ["POST"],
      matcher: "/admin/orders/:id/fulfillments/:fulfillment_id/mark-as-delivered",
      middlewares: [requirePaidBeforeFulfillment],
    },
    {
      method: ["POST"],
      matcher: "/admin/fulfillments/:id/shipment",
      middlewares: [requirePaidBeforeShipment],
    },
    {
      method: ["POST"],
      matcher: "/admin/fulfillments",
      middlewares: [denyDetachedFulfillment],
    },
    {
      method: ["POST"],
      matcher: "/admin/workflows-executions/:workflow_id/run",
      middlewares: [denyFulfillmentWorkflowRun],
    },
  ],
})
