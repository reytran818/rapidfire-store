/**
 * Every place the store depends on Medusa behaviour that is not a stable public API. The guard test
 * (`__tests__/medusa-upgrade-guard.unit.spec.ts`) fails when the installed Medusa differs from
 * PINNED_MEDUSA_VERSION and prints this list. `docs/UPGRADING.md` explains each entry in prose.
 * File paths are relative to apps/backend.
 */
export const PINNED_MEDUSA_VERSION = "2.21.2"

/** Packages that must all move together with the core. */
export const MEDUSA_CORE_PACKAGES = ["@medusajs/medusa", "@medusajs/framework", "@medusajs/core-flows", "@medusajs/payment"]

export type UpgradeTouchpoint = {
  id: string
  title: string
  /** What to re-check after an upgrade. */
  check: string
  files: string[]
}

export const UPGRADE_TOUCHPOINTS: UpgradeTouchpoint[] = [
  {
    id: "hook-complete-cart-validate",
    title: "completeCartWorkflow validate hook",
    check: "Hook still exists, still receives { cart }, and Medusa still allows one handler. Every checkout guard (21+, payment provider, Cash App caps) runs here.",
    files: ["src/workflows/hooks/validate-age.ts", "src/lib/checkout-validation.ts"],
  },
  {
    id: "hook-complete-cart-stock",
    title: "completeCartWorkflow beforePaymentAuthorization and orderCreated hooks (both @ignore in the typings)",
    check: "Both hooks are still declared (completeCartWorkflow.hooks.beforePaymentAuthorization / orderCreated at runtime), beforePaymentAuthorization still runs after reserveInventoryStep and before authorizePaymentSessionStep inside the branch that creates the order, orderCreated still receives { order_id, cart_id }, and a thrown error still compensates the order and its reservation. Never reached on a replay of a completed cart.",
    files: ["src/workflows/hooks/complete-cart-stock.ts", "src/lib/inventory/cart-pool-stock.ts", "src/lib/inventory/oversold-order.ts"],
  },
  {
    id: "hook-refresh-cart-payment",
    title: "refreshCartItemsWorkflow beforeRefreshingPaymentCollection and updateCartPromotionsWorkflow setPromotionContext hooks",
    check: "Hooks still run between the cart refresh and the payment collection refresh, so quotes and instructions use the final price.",
    files: ["src/workflows/hooks/cart-settle.ts", "src/lib/cart-settle.ts", "src/lib/promotion-context.ts"],
  },
  {
    id: "complete-cart-lock-ttl",
    title: "completeCartWorkflow per-cart lock lifetime (mirrored constant)",
    check: "The two minute lock in core-flows complete-cart is mirrored by COMPLETE_CART_LOCK_TTL_MS; the crypto re-check job relies on it.",
    files: ["src/modules/crypto-payment/lib/recheck.ts", "src/jobs/recheck-crypto-payments.ts"],
  },
  {
    id: "staff-repository-guard",
    title: "Staff authorization wrapped around MikroOrmBase.transaction and every workflow compensate handler",
    check: "MikroOrmBase.prototype.transaction signature, WorkflowManager.getWorkflows() and handlers_ shape, compensate call signature.",
    files: ["src/modules/staff/authorization.ts"],
  },
  {
    id: "staff-payment-service-guard",
    title: "PaymentModuleService methods wrapped (capturePayment, refundPayment, capturePaymentFromProvider_, refundPaymentFromProvider_, session and account-holder methods)",
    check: "Imports @medusajs/payment/dist/services/payment-module directly; method names, the baseRepository_ field and the commit-before-provider-call order must be unchanged.",
    files: ["src/modules/staff/authorization.ts"],
  },
  {
    id: "staff-plugin-refund-guard",
    title: "Payment plugin reconcileRefund replaced at runtime",
    check: "The plugin's .medusa/server/src/lib/refunds.js path and the reconcileRefund argument order (container is the fourth argument).",
    files: ["src/modules/staff/authorization.ts"],
  },
  {
    id: "staff-user-creation-guard",
    title: "createUsersWorkflow run and cancel replaced via MedusaWorkflow.getWorkflow",
    check: "createUsersWorkflowId, the run/cancel signatures, grouped event release (eventGroupId, preventReleaseEvents) and the invite and account workflows.",
    files: ["src/workflows/hooks/staff-account-creation.ts", "src/lib/staff/account-creation.ts", "src/lib/staff/owners.ts", "src/lib/staff/creation-auth.ts"],
  },
  {
    id: "staff-route-policy",
    title: "Admin route policy (blocks workflow-engine HTTP entrypoints, gates every /admin request by role)",
    check: "New or renamed core /admin routes still fall under a policy entry; the workflow-engine run/step/cancel routes are still blocked.",
    files: ["src/lib/staff/route-policy.ts", "src/lib/staff/routes.ts", "src/lib/staff/gate.ts"],
  },
  {
    id: "feelings-write-guard",
    title: "Product, product category and strain profile service methods wrapped at workflow discovery",
    check: "Method names createProducts, updateProducts, upsertProducts, deleteProducts and the category equivalents on the product module service, and the link service create/dismiss methods.",
    files: ["src/workflows/hooks/feelings-write-guard.ts", "src/lib/ai/feelings/write-guard.ts"],
  },
  {
    id: "middlewares-core-routes",
    title: "Core routes given extra middleware in src/api/middlewares.ts",
    check: "POST /store/customers, POST /store/carts/:id/complete, GET /store/products*, POST /store/search, POST /admin/orders/:id/fulfillments, POST /auth/:provider/user: route still exists, the middleware order still runs ours first.",
    files: ["src/api/middlewares.ts", "src/api/store/social-auth/block-core-create.ts", "src/lib/strain-profile-fields.ts", "src/modules/cashapp-payment/lib/fulfillment-guard.ts"],
  },
  {
    id: "middlewares-cart-and-payment-routes",
    title: "Cart, promotion, payment session and inventory routes wrapped by lib route lists",
    check: "Cart mutation routes (line items, promotions, shipping methods, customer, taxes), POST /store/payment-collections/:id/payment-sessions and the admin inventory, reservation, cancel and return routes still exist with the same paths and params.",
    files: [
      "src/modules/crypto-payment/lib/cart-lock.ts",
      "src/lib/pricing-rules/routes.ts",
      "src/lib/loyalty/routes.ts",
      "src/lib/inventory/request-hooks.ts",
    ],
  },
  {
    id: "core-workflows-called",
    title: "Core workflows run directly (cart, product, payment, order, user, region)",
    check: "Input shapes of addToCartWorkflow, deleteLineItemsWorkflow, createCartWorkflow, updateCartWorkflow, refundPaymentWorkflow, capturePaymentWorkflow, cancelOrderWorkflow, createOrderFulfillmentWorkflow, createOrderShipmentWorkflow, create/updateProductsWorkflow, updateRegionsWorkflow, acquireLockStep and releaseLockStep.",
    files: [
      "src/lib/deals/bundle-service.ts",
      "src/lib/loyalty/cart-credit.ts",
      "src/workflows/loyalty/refund-payment.ts",
      "src/modules/cashapp-payment/workflows/capture-cashapp-payment.ts",
      "src/modules/cashapp-payment/workflows/cancel-unpaid-cashapp-order.ts",
      "src/lib/staff/order-actions.ts",
      "src/lib/payment-providers.ts",
      "src/workflows/listing/create-draft-product.ts",
      "src/workflows/listing/apply-to-product.ts",
    ],
  },
  {
    id: "payment-providers",
    title: "Custom payment providers (crypto, Cash App) and the payment plugin",
    check: "AbstractPaymentProvider method contract (initiatePayment, authorizePayment, capturePayment, refundPayment, cancelPayment, webhook) and the session data the plugin and provider exchange.",
    files: ["src/modules/crypto-payment/service.ts", "src/modules/cashapp-payment/service.ts", "medusa-config.ts"],
  },
  {
    id: "auth-providers",
    title: "Auth module providers (Google, custom Apple) and per-actor auth methods",
    check: "AbstractAuthModuleProvider contract, authMethodsPerActor config key, the 15 minute reset token and the auth.password_reset event.",
    files: ["src/modules/auth-apple/service.ts", "src/lib/social-auth/config.ts", "src/subscribers/auth-password-reset.ts"],
  },
  {
    id: "infra-modules",
    title: "Redis cache, event bus, workflow engine and locking modules; file and notification providers",
    check: "Module resolve paths and option names in medusa-config.ts; file provider options in src/lib/file/config.ts.",
    files: ["medusa-config.ts", "src/lib/file/config.ts", "src/lib/email/config.ts"],
  },
  {
    id: "ordered-locking",
    title: "Medusa's Redis lock with its key acquisition replaced",
    check: "The default export of @medusajs/medusa/locking-redis still has services[0] and loaders, execute still calls acquire_(keys, { ownerId, awaitQueue: true, expire }, token), and a key taken by acquire_ still ends at release(keys, { ownerId }). If Medusa now takes several keys one after the other and hands them back on failure, remove this module and name @medusajs/medusa/locking-redis in medusa-config.ts again.",
    files: ["src/modules/ordered-locking/index.ts", "medusa-config.ts"],
  },
  {
    id: "admin-extensions",
    title: "Admin dashboard routes and widgets",
    check: "@medusajs/admin-sdk defineRouteConfig and defineWidgetConfig, widget injection zones, @medusajs/ui and @medusajs/icons component props.",
    files: ["src/admin/README.md"],
  },
  {
    id: "migration-seed",
    title: "Bootstrap migration script and store setup helpers",
    check: "Migration scripts run once by file name; setup flows use regions, sales channels, stock locations and publishable key workflows.",
    files: ["src/migration-scripts/initial-data-seed.ts", "src/lib/store-bootstrap.ts"],
  },
  {
    id: "erasure-writer-guard-call-shapes",
    title: "Module update call shapes used by core-flows (erasure writer guard: cart, customer, order and the other guarded modules)",
    check: "The unit test core-flows-call-shapes lists every update call core-flows makes on any guarded module; if it changes, extend writer-guard.ts and the cart, customer and order writer-guard integration specs, then run `DB_TEMP_NAME=rf_itest_<lane> npm run verify -- --integration` (verify refuses any name outside rf_itest_). That run is REQUIRED for a Medusa upgrade.",
    files: ["src/lib/data-requests/writer-guard.ts", "integration-tests/modules/cart-writer-guard.spec.ts", "integration-tests/modules/customer-writer-guard.spec.ts", "integration-tests/modules/order-writer-guard.spec.ts", "integration-tests/http/cart-update-workflow.spec.ts"],
  },
]

export function describeTouchpoints(): string {
  return UPGRADE_TOUCHPOINTS.map((t) => `- ${t.title}\n    check: ${t.check}\n    files: ${t.files.join(", ")}`).join("\n")
}
