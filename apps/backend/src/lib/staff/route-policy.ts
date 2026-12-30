// Which permission each /admin route needs, and how to describe it in the activity log. Pure data and matching,
// no Medusa imports, so it is unit-tested directly. First match wins: put specific patterns before general ones.
//
// Pattern syntax: "/admin/orders/:id/fulfillments" (":x" = one segment), a trailing "/*" = anything below.
// Unlisted reads need settings.edit (owner only). Writes not listed here need
// `admin.write` (owner, manager): a new route added by any lane is closed to the other roles until listed.
import type { Permission } from "./roles"

export type MoneyInfo = {
  /** Body keys tried in order for the amount (major units, or *_cents / 100). */
  bodyKeys?: readonly string[]
  /** Core capture/refund defaults to the server-side payment amount when no amount is supplied. */
  paymentAmount?: boolean
  /** Always capture the full server amount, ignoring client amount fields. */
  fullPaymentAmount?: boolean
  /** Response shapes tried: ["payout", "amount"] reads json.payout.amount. */
  responsePath?: readonly string[]
}

export type RoutePolicy = {
  methods: readonly string[]
  pattern: string
  permission: Permission | null
  /** Refuse this endpoint for every credential, including owners and secret API keys. */
  blocked?: string
  /** Friendly activity-log action; generic routes fall back to "<method> <pattern>". */
  action?: string
  /** Path param that holds the target id, and its type name. */
  target?: { type: string; param: string }
  money?: MoneyInfo
  /** A user may call this on their own record without the permission (profile edit). */
  selfParam?: string
  /** Body keys (any depth) that raise the requirement: `{ prices: "prices.edit" }`. */
  bodyKeyRequires?: Readonly<Record<string, Permission>>
  /** Body values (any depth) that raise the requirement: `{ status: { published: "catalog.publish" } }`. */
  bodyValueRequires?: Readonly<Record<string, Readonly<Record<string, Permission>>>>
  /** Permissions selected by a top-level action value must survive all downstream awaits. */
  actionRequires?: Readonly<Record<string, Permission>>
  /** Further permissions this route needs on top of `permission` (read routes that hold two kinds of data). */
  alsoRequires?: readonly Permission[]
}

const W = ["POST", "PUT", "PATCH", "DELETE"] as const
const G = ["GET", "HEAD"] as const
const ALL_WRITES = W
const ALL_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const

// `metadata.sale_price` becomes a charged price when the sale list is built from it.
const PRICE_REQUIRES = { prices: "prices.edit", sale_price: "prices.edit" } as const satisfies Readonly<Record<string, Permission>>
const PUBLISH_REQUIRES = { status: { published: "catalog.publish" } } as const satisfies Readonly<Record<string, Readonly<Record<string, Permission>>>>

const ORDER_TARGET = { type: "order", param: "id" } as const

export const ROUTE_POLICIES: readonly RoutePolicy[] = [
  // Shop settings (business details, alert lists, email wording, order timing): owner only.
  { methods: G, pattern: "/admin/shop-settings", permission: "settings.edit" },
  { methods: W, pattern: "/admin/shop-settings/email-preview", permission: "settings.edit" },
  { methods: W, pattern: "/admin/shop-settings/email-test", permission: "settings.edit", action: "shop_settings.test_email_sent" },
  { methods: W, pattern: "/admin/shop-settings/groups/:group", permission: "settings.edit", action: "shop_settings.changed", target: { type: "shop_settings", param: "group" } },
  { methods: G, pattern: "/admin/delivery/settings", permission: "admin.write" },
  { methods: W, pattern: "/admin/delivery/settings", permission: "admin.write", action: "delivery.settings_changed" },
  { methods: G, pattern: "/admin/deliveries", permission: "deliveries.view" },
  { methods: G, pattern: "/admin/deliveries/orders/:id", permission: "customers.view" },
  { methods: G, pattern: "/admin/deliveries/*", permission: "deliveries.view" },
  { methods: W, pattern: "/admin/deliveries/*", permission: "orders.fulfil", action: "delivery.order_changed" },
  { methods: ["GET"], pattern: "/admin/reporting-bridge/totals", permission: "reports.view" },
  // Shipping accounts: reads hold customer and order ids; packers assign orders; owner/manager edit accounts and move customers.
  // Customer search is a READ sent as POST (the email or phone stays out of URLs and access logs); not audited (gate SKIP_AUDIT).
  { methods: ["POST"], pattern: "/admin/shipping-accounts/search", permission: "customers.view" },
  { methods: G, pattern: "/admin/shipping-accounts/export", permission: "customers.view", alsoRequires: ["reports.view"] },
  { methods: G, pattern: "/admin/shipping-accounts", permission: "customers.view" },
  { methods: G, pattern: "/admin/shipping-accounts/*", permission: "customers.view" },
  { methods: ["POST"], pattern: "/admin/shipping-accounts/orders/:id", permission: "orders.fulfil", action: "shipping_account.order_assigned", target: ORDER_TARGET },
  { methods: ["POST"], pattern: "/admin/shipping-accounts", permission: "admin.write", action: "shipping_account.created" },
  { methods: ["POST"], pattern: "/admin/shipping-accounts/accounts/:id", permission: "admin.write", action: "shipping_account.updated", target: { type: "shipping-account", param: "id" } },
  { methods: ["POST"], pattern: "/admin/shipping-accounts/reassign", permission: "admin.write", action: "shipping_account.customer_reassigned" },
  { methods: ["POST"], pattern: "/admin/shipping-accounts/repair-links", permission: "orders.fulfil", action: "shipping_account.links_repaired" },
  { methods: ["POST"], pattern: "/admin/staff/api-keys/:id/role", permission: "staff.manage", action: "staff.role_changed", target: { type: "api-key", param: "id" } },
  { methods: G, pattern: "/admin/data-requests", permission: "customers.export" },
  { methods: ["POST"], pattern: "/admin/data-requests", permission: "customers.export", action: "data_request.requested" },
  // --- this module's own routes (read of /me is open) -------------------------------------------------------
  { methods: G, pattern: "/admin/staff/me", permission: null },
  // Owner decision 2026-12-04 (managers create staff): staff.invite (owner, manager) opens the Staff page, the role route
  // and staff invites. WHICH roles a caller may give is decided by the staff module service inside the role transaction
  // (roleChangeRefusal) and by the invite routes under the staff account lock (inviteChangeRefusal): a manager only below manager.
  { methods: G, pattern: "/admin/staff/roles", permission: "staff.invite" },
  { methods: ["POST"], pattern: "/admin/staff/roles/:userId", permission: "staff.invite", action: "staff.role_changed", target: { type: "user", param: "userId" } },
  { methods: G, pattern: "/admin/staff/invites", permission: "staff.invite" },
  { methods: ["POST"], pattern: "/admin/staff/invites", permission: "staff.invite", action: "staff.invite_sent" },
  { methods: ["POST"], pattern: "/admin/staff/invites/:id/resend", permission: "staff.invite", action: "staff.invite_resent", target: { type: "invite", param: "id" } },
  { methods: ["DELETE"], pattern: "/admin/staff/invites/:id", permission: "staff.invite", action: "staff.invite_revoked", target: { type: "invite", param: "id" } },
  { methods: G, pattern: "/admin/staff/audit/export.csv", permission: "audit.export" },
  { methods: G, pattern: "/admin/staff/audit", permission: "audit.view" },
  { methods: G, pattern: "/admin/staff/notes", permission: "customers.view" },
  { methods: ["POST"], pattern: "/admin/staff/notes", permission: "orders.notes", action: "notes.added", actionRequires: { close_proposal: "staff.manage" } },
  { methods: G, pattern: "/admin/staff/flags", permission: "customers.view" },
  { methods: ["POST", "DELETE"], pattern: "/admin/staff/flags", permission: "orders.notes", action: "flags.changed",
    // The tester flag removes a buyer from sales reports, totals, forecasts, recommendations and search popularity: owner/manager only.
    bodyValueRequires: { flag: { tester: "admin.write" } } },
  { methods: G, pattern: "/admin/staff/orders", permission: "customers.view" },
  // Counts and oldest age per order stage, plus the late orders' ids and numbers: the packing and payments desk reads it.
  // An order id opens the order (email, shipping address) on the store API, so it needs customers.view as well as
  // admin.read (access audit round 8): a role-less account holds admin.read only. Fulfilment, support, accountant,
  // manager and owner hold both; the desk role (no admin.read) stays refused as before.
  { methods: G, pattern: "/admin/staff/orders/stages", permission: "admin.read", alsoRequires: ["customers.view"] },
  // Order-stage report: counts and late order ids (no names, emails or addresses), readable without reports.view.
  { methods: G, pattern: "/admin/staff/order-stages", permission: "admin.read", alsoRequires: ["customers.view"] },
  // The bulk route itself requires orders.fulfil for the fulfil and ship actions; a bulk note needs only orders.notes.
  { methods: ["POST"], pattern: "/admin/staff/orders/bulk", permission: "orders.notes", action: "orders.bulk", actionRequires: { fulfil: "orders.fulfil", ship: "orders.fulfil" } },
  { methods: G, pattern: "/admin/staff/orders/:id/tracking", permission: "customers.view" },
  { methods: ["POST"], pattern: "/admin/staff/orders/:id/tracking", permission: "orders.fulfil", action: "orders.tracking_added", target: ORDER_TARGET },
  // Order desk (read-only): live buy-again for a customer, and the claim-email state. The resend needs customers.export (owner and manager only: it emails a customer).
  { methods: G, pattern: "/admin/staff/customers/lookup", permission: "customers.view" },
  { methods: G, pattern: "/admin/staff/recommendations/also-bought", permission: "catalog.view" },
  { methods: G, pattern: "/admin/staff/customers/:id/buy-again", permission: "customers.view" },
  { methods: G, pattern: "/admin/staff/customers/:id/claim-status", permission: "customers.view" },
  { methods: ["POST"], pattern: "/admin/staff/customers/:id/claim-resend", permission: "customers.export", action: "customers.claim_resent", target: { type: "customer", param: "id" } },
  // The masked email log is an ordinary read for the support desk; its retry (POST) stays admin.write below.
  { methods: G, pattern: "/admin/email/log", permission: "customers.view" },
  // Back-in-stock waiting counts per product (counts only, no addresses): the Buying and Low stock demand signal.
  { methods: G, pattern: "/admin/stock-alerts", permission: "catalog.view" },
  { methods: G, pattern: "/admin/staff/customers/:id/email-status", permission: "customers.view" },
  // Email campaigns: the audience COUNT is an aggregate (marketing.stats, like the rest of /admin/email); preview, test and send need email.send (owner, manager and growth).
  { methods: G, pattern: "/admin/email/campaigns", permission: "marketing.stats" },
  { methods: ["POST"], pattern: "/admin/email/campaigns/preview", permission: "email.send", action: "email.campaign_previewed" },
  { methods: ["POST"], pattern: "/admin/email/campaigns/test", permission: "email.send", action: "email.campaign_test_sent" },
  { methods: ["POST"], pattern: "/admin/email/campaigns/send", permission: "email.send", action: "email.campaign_sent" },
  { methods: ALL_METHODS, pattern: "/admin/staff/*", permission: "staff.manage" },

  // --- Cash App (payments lane routes) ------------------------------------------------------------------------
  {
    methods: ["POST"],
    pattern: "/admin/cashapp/payments/:id/capture",
    permission: "payments.mark_paid",
    action: "cashapp.mark_paid",
    target: { type: "cashapp_payment", param: "id" },
    money: { bodyKeys: ["amount_received"] },
  },
  {
    methods: ["POST"],
    pattern: "/admin/cashapp/payments/:id/cancel",
    permission: "payments.cancel_unpaid",
    action: "cashapp.cancel_unpaid",
    target: { type: "cashapp_payment", param: "id" },
  },
  // Read-only matching helper (nothing is written), so the role that proposes matches does not need to be able to mark paid.
  { methods: ["POST"], pattern: "/admin/cashapp/payments/propose-matches", permission: "payments.view" },
  { methods: ["POST"], pattern: "/admin/cashapp/auto-cancel", permission: "payments.cancel_unpaid", action: "cashapp.auto_cancel_run" },
  { methods: ALL_WRITES, pattern: "/admin/cashapp/*", permission: "payments.mark_paid" },
  { methods: ["POST"], pattern: "/admin/crypto/payments/:id/capture", permission: "payments.mark_paid", action: "crypto.capture_now", target: { type: "crypto_payment", param: "id" }, money: { fullPaymentAmount: true } },
  { methods: ALL_WRITES, pattern: "/admin/crypto/*", permission: "payments.mark_paid" },

  // --- access, workflows and plugin routes: owner only (parity with the invite/workflow escalation review) ---------------
  // Runner mutations bypass guarded actions and can resume compensation with arbitrary input.
  // Keep monitoring reads owner-only and refuse every runner write, including future endpoints.
  { methods: ALL_WRITES, pattern: "/admin/workflows-executions/*", permission: "staff.manage", action: "workflows.executions", blocked: "Workflow execution writes are disabled. Use the guarded admin action instead." },
  { methods: G, pattern: "/admin/workflows-executions/*", permission: "staff.manage", action: "workflows.executions" },
  { methods: G, pattern: "/admin/invites", permission: "settings.edit" },
  { methods: G, pattern: "/admin/invites/*", permission: "settings.edit" },
  { methods: G, pattern: "/admin/api-keys", permission: "settings.edit" },
  { methods: G, pattern: "/admin/api-keys/*", permission: "settings.edit" },
  { methods: G, pattern: "/admin/rbac/me/permissions", permission: "admin.ui" },
  { methods: G, pattern: "/admin/rbac/*", permission: "staff.manage" },
  { methods: G, pattern: "/admin/users/:id/auth-providers", permission: "settings.edit" },
  { methods: G, pattern: "/admin/plugins", permission: "settings.edit" },
  { methods: G, pattern: "/admin/index/details", permission: "settings.edit" },
  { methods: ["POST"], pattern: "/admin/index/sync", permission: "settings.edit" },
  { methods: ALL_METHODS, pattern: "/admin/search-indexes/*", permission: "settings.edit" },
  { methods: ALL_METHODS, pattern: "/admin/search-indexes", permission: "settings.edit" },

  // --- OctoCart plugin (card payments through OctoSwitch) -------------------------------------------------------------
  { methods: ALL_METHODS, pattern: "/admin/octocart/setup", permission: "settings.edit", action: "octocart.setup" },
  { methods: ALL_METHODS, pattern: "/admin/octocart/onboarding/*", permission: "settings.edit", action: "octocart.onboarding" },
  { methods: ALL_METHODS, pattern: "/admin/octocart/connections/*", permission: "settings.edit", action: "octocart.connection" },
  { methods: ["POST"], pattern: "/admin/octocart/payments/:id/capture", permission: "payments.capture", action: "octocart.captured", target: { type: "payment", param: "id" }, money: {} },
  { methods: ["POST"], pattern: "/admin/octocart/payments/:id/cancel", permission: "payments.cancel_unpaid", action: "octocart.payment_canceled", target: { type: "payment", param: "id" } },
  { methods: ["POST"], pattern: "/admin/octocart/refund-intents", permission: "payments.refund", action: "octocart.refund_intent", money: { bodyKeys: ["amount_minor"] } },
  { methods: ["POST"], pattern: "/admin/octocart/refund-intents/:id/reconcile", permission: "payments.refund", action: "octocart.refund_reconciled", target: { type: "refund_intent", param: "id" } },
  { methods: G, pattern: "/admin/octocart/refund-intents", permission: "payments.refund" },
  { methods: ["POST"], pattern: "/admin/octocart/source-orders/:id/fulfillments", permission: "orders.fulfil", action: "orders.fulfillment_created", target: ORDER_TARGET },
  { methods: ["POST"], pattern: "/admin/octocart/source-orders/:id/shipments", permission: "orders.fulfil", action: "orders.shipment_created", target: ORDER_TARGET },
  { methods: ALL_METHODS, pattern: "/admin/octocart/*", permission: "settings.edit" },
  // Plugin 0.9.0 /admin/octopay family: direct-order actions (fulfil, ship, cancel and refund, return and refund),
  // tracking fixes, store pairing and connection, sub-store forwarding, order copies, stock holds, supply and Link
  // Shield. Owner-only (settings.edit) except the two read-only status pages below (owner decision 2026-12-07).
  { methods: ["POST"], pattern: "/admin/octopay/orders/:id/actions", permission: "settings.edit", action: "octopay.order_action", target: ORDER_TARGET },
  { methods: ["POST"], pattern: "/admin/octopay/orders/:id/ship-order", permission: "settings.edit", action: "orders.shipment_created", target: ORDER_TARGET },
  { methods: ["POST"], pattern: "/admin/octopay/orders/:id/fulfillments/:fulfillment_id/tracking", permission: "settings.edit", action: "octopay.tracking_corrected", target: ORDER_TARGET },
  // Plugin 0.9.2 adds GET status, tracking-health and versions, and GET/POST main-store/copies/:id/refund (a sub-store
  // asks the main store to refund part of a shipped order copy). tracking-health and the refund route stay owner-only.
  { methods: ["POST"], pattern: "/admin/octopay/main-store/copies/:id/refund", permission: "settings.edit", action: "octopay.copy_refund_requested" },
  // Owner decision 2026-12-07: the read-only plugin status panel and version page are open to owner and manager
  // (payments.plugin_status_view). Exact paths, GET and HEAD only; tracking-health and every write stay owner-only.
  { methods: G, pattern: "/admin/octopay/status", permission: "payments.plugin_status_view" },
  { methods: G, pattern: "/admin/octopay/versions", permission: "payments.plugin_status_view" },
  { methods: ALL_METHODS, pattern: "/admin/octopay/*", permission: "settings.edit" },

  // --- money that the core order page can move without the payment routes ---------------------------------------------
  { methods: ["POST"], pattern: "/admin/payment-collections/:id/mark-as-paid", permission: "payments.capture", action: "payments.marked_paid", target: { type: "payment_collection", param: "id" }, money: { bodyKeys: ["amount"] } },
  { methods: ALL_WRITES, pattern: "/admin/payment-collections/*", permission: "payments.capture", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/payment-collections", permission: "payments.capture", money: {} },
  { methods: ["POST"], pattern: "/admin/orders/:id/credit-lines", permission: "payments.refund", action: "orders.credit_line_added", target: ORDER_TARGET, money: { bodyKeys: ["amount"] } },
  { methods: ["POST"], pattern: "/admin/orders/:id/payment-sessions/authorize", permission: "payments.capture", action: "payments.authorized", target: ORDER_TARGET },

  { methods: ["POST"], pattern: "/admin/payments/:id/refund/clear-unconfirmed", permission: "payments.refund", action: "payments.refund_unconfirmed_cleared", target: { type: "payment", param: "id" } },
  { methods: ["POST"], pattern: "/admin/payments/:id/refunds/:refundId/allocation", permission: "payments.refund", action: "payments.refund_allocation_recorded", target: { type: "refund", param: "refundId" } },

  // --- core order and payment routes --------------------------------------------------------------------------
  { methods: ["POST"], pattern: "/admin/orders/:id/fulfillments", permission: "orders.fulfil", action: "orders.fulfillment_created", target: ORDER_TARGET },
  { methods: ["POST"], pattern: "/admin/orders/:id/fulfillments/:fid/shipments", permission: "orders.fulfil", action: "orders.shipment_created", target: ORDER_TARGET },
  { methods: ["POST"], pattern: "/admin/orders/:id/fulfillments/:fid/mark-as-delivered", permission: "orders.fulfil", action: "orders.marked_delivered", target: ORDER_TARGET },
  { methods: ["POST"], pattern: "/admin/orders/:id/fulfillments/:fid/cancel", permission: "orders.fulfil", action: "orders.fulfillment_canceled", target: ORDER_TARGET },
  { methods: ["POST"], pattern: "/admin/orders/:id/cancel", permission: "orders.cancel", action: "orders.canceled", target: ORDER_TARGET },
  { methods: ["POST"], pattern: "/admin/orders/:id/archive", permission: "orders.edit", action: "orders.archived", target: ORDER_TARGET },
  { methods: ["POST"], pattern: "/admin/orders/:id/complete", permission: "orders.edit", action: "orders.completed", target: ORDER_TARGET },
  { methods: ["POST"], pattern: "/admin/orders/:id/transfer", permission: "orders.edit", action: "orders.transferred", target: ORDER_TARGET },
  {
    methods: ["POST"],
    pattern: "/admin/payments/:id/capture",
    permission: "payments.capture",
    action: "payments.captured",
    target: { type: "payment", param: "id" },
    money: { bodyKeys: ["amount"], paymentAmount: true },
  },
  {
    methods: ["POST"],
    pattern: "/admin/payments/:id/refund",
    permission: "payments.refund",
    action: "payments.refunded",
    target: { type: "payment", param: "id" },
    money: { bodyKeys: ["amount"], paymentAmount: true },
  },
  { methods: ["POST"], pattern: "/admin/orders/:id", permission: "orders.edit", action: "orders.updated", target: ORDER_TARGET },
  { methods: ALL_WRITES, pattern: "/admin/orders/*", permission: "orders.edit" },
  { methods: ALL_WRITES, pattern: "/admin/order-edits/*", permission: "orders.edit", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/draft-orders/*", permission: "orders.edit", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/returns/*", permission: "orders.edit", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/claims/*", permission: "orders.edit", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/exchanges/*", permission: "orders.edit", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/refund-reasons/*", permission: "payments.refund" },
  { methods: ALL_WRITES, pattern: "/admin/payments/*", permission: "payments.refund" },

  // --- prices, promotions ---------------------------------------------------------------------------------------
  { methods: ALL_WRITES, pattern: "/admin/price-lists/*", permission: "prices.edit", action: "prices.price_list_changed", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/price-preferences/*", permission: "prices.edit", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/promotions/*", permission: "prices.edit", action: "prices.promotion_changed", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/campaigns/*", permission: "prices.edit", money: {} },

  // --- catalogue (a product edit that carries prices needs prices.edit) -------------------------------------------
  // Medusa has two import addresses. The file sets prices and statuses, which the body rules below cannot see.
  ...["/admin/products/import", "/admin/products/import/*", "/admin/products/imports", "/admin/products/imports/*"].map((pattern): RoutePolicy => ({
    methods: ALL_WRITES, pattern, permission: "prices.edit", alsoRequires: ["catalog.publish"], action: "catalog.import",
  })),
  // Publishing is a separate act (catalog.publish: owner and manager): a product body that sets status "published" needs it.
  { methods: ALL_WRITES, pattern: "/admin/products/*", permission: "catalog.edit", bodyKeyRequires: PRICE_REQUIRES, bodyValueRequires: PUBLISH_REQUIRES },
  { methods: ALL_WRITES, pattern: "/admin/product-variants/*", permission: "catalog.edit", bodyKeyRequires: PRICE_REQUIRES },
  { methods: ALL_WRITES, pattern: "/admin/product-categories/*", permission: "catalog.edit" },
  { methods: ALL_WRITES, pattern: "/admin/collections/*", permission: "catalog.edit" },
  { methods: ALL_WRITES, pattern: "/admin/product-tags/*", permission: "catalog.edit" },
  { methods: ALL_WRITES, pattern: "/admin/product-types/*", permission: "catalog.edit" },
  { methods: ALL_WRITES, pattern: "/admin/uploads/*", permission: "catalog.edit" },
  { methods: ALL_WRITES, pattern: "/admin/uploads", permission: "catalog.edit" },
  { methods: ["POST"], pattern: "/admin/catalog-health/products/:id/image-alt", permission: "catalog.edit", action: "catalog.image_alt_changed", target: { type: "product", param: "id" } },
  { methods: ["POST"], pattern: "/admin/lab-data/products/:id/feelings/suggest", permission: "catalog.edit" },
  { methods: ["POST"], pattern: "/admin/listing-assistant/generations/:id/feelings/suggest", permission: "catalog.edit" },
  { methods: ALL_WRITES, pattern: "/admin/lab-data/*", permission: "lab.edit" },
  { methods: ALL_WRITES, pattern: "/admin/listing-assistant/*", permission: "listing.use" },

  // Make units returns calculated costs; stock editing alone must not expose them.
  // --- costs and profit (staff only; viewing = owner, manager, accountant; entering a cost at receiving = inventory.edit) --------
  { methods: ["POST"], pattern: "/admin/costs/make-units", permission: "inventory.edit", alsoRequires: ["costs.view"], action: "costs.units_made" },
  { methods: ["POST"], pattern: "/admin/costs/make-units/:id/undo", permission: "inventory.edit", alsoRequires: ["costs.view"], action: "costs.units_unmade" },
  { methods: G, pattern: "/admin/costs/operating", permission: "costs.view" },
  { methods: ALL_WRITES, pattern: "/admin/costs/operating", permission: "costs.edit", action: "costs.running_changed" },
  { methods: ALL_WRITES, pattern: "/admin/costs/operating/:id", permission: "costs.edit", action: "costs.running_changed" },
  { methods: G, pattern: "/admin/costs", permission: "costs.view" },
  { methods: G, pattern: "/admin/costs/*", permission: "costs.view" },
  { methods: ALL_WRITES, pattern: "/admin/costs", permission: "costs.edit", action: "costs.changed" },
  { methods: ALL_WRITES, pattern: "/admin/costs/*", permission: "costs.edit", action: "costs.changed" },
  // The gate redacts receiving costs on restock responses without costs.view, including replays.
  { methods: ["POST"], pattern: "/admin/inventory-ops/restock/apply", permission: "inventory.edit" },
  { methods: G, pattern: "/admin/inventory-ops/restock", permission: "inventory.history" },
  { methods: G, pattern: "/admin/inventory-ops/restock/stock.csv", permission: "inventory.view" },
  { methods: G, pattern: "/admin/inventory-ops/restock/:id", permission: "inventory.history" },
  // Unknown future restock reads retain the cost boundary until explicitly classified.
  { methods: G, pattern: "/admin/inventory-ops/restock/*", permission: "costs.view" },

  // --- stock ----------------------------------------------------------------------------------------------------
  { methods: ALL_WRITES, pattern: "/admin/inventory-items/*", permission: "inventory.edit" },
  { methods: ALL_WRITES, pattern: "/admin/inventory-ops/*", permission: "inventory.edit" },
  { methods: ALL_WRITES, pattern: "/admin/reservations/*", permission: "inventory.edit" },
  // A location carries the shipping and sales channel links that checkout needs: a setting, not a stock count.
  { methods: ALL_WRITES, pattern: "/admin/stock-locations/*", permission: "settings.edit", action: "settings.stock_location_changed" },
  { methods: G, pattern: "/admin/forecasting/*", permission: "buying.view" },
  { methods: G, pattern: "/admin/forecasting", permission: "buying.view" },
  { methods: ALL_WRITES, pattern: "/admin/forecasting/*", permission: "buying.edit" },

  // --- affiliates, visitors, reports ------------------------------------------------------------------------------
  { methods: ["POST"], pattern: "/admin/affiliates/:id/payouts", permission: "affiliates.payout", action: "affiliates.payout_recorded", target: { type: "affiliate", param: "id" }, money: { bodyKeys: ["amount"], responsePath: ["payout", "amount"] } },
  { methods: G, pattern: "/admin/affiliates/*", permission: "affiliates.view" },
  { methods: G, pattern: "/admin/affiliates", permission: "affiliates.view" },
  { methods: ALL_WRITES, pattern: "/admin/affiliates/*", permission: "affiliates.manage" },
  { methods: ALL_WRITES, pattern: "/admin/affiliates", permission: "affiliates.manage" },
  { methods: G, pattern: "/admin/visitors/*", permission: "visitors.view" },
  { methods: G, pattern: "/admin/visitors", permission: "visitors.view" },
  // Filing and licence deadlines (staff only data, no personal data): owner, manager and the accountant see them (reports.view, like the sales numbers); owner and manager change them.
  { methods: G, pattern: "/admin/compliance-dates", permission: "reports.view" },
  { methods: ALL_WRITES, pattern: "/admin/compliance-dates", permission: "admin.write" },
  { methods: ALL_WRITES, pattern: "/admin/compliance-dates/*", permission: "admin.write" },
  { methods: ["GET"], pattern: "/admin/reports/flywheel", permission: "reports.view" },
  { methods: G, pattern: "/admin/reports/payments.csv", permission: "reports.view" },
  // The Dashboard overview: sales for reports.view; the route adds profit, cost and margin only for costs.view (callerCan).
  { methods: ["GET"], pattern: "/admin/reports/overview", permission: "reports.view" },
  { methods: G, pattern: "/admin/reports/*", permission: "reports.view" },
  // Customer and order exports hold personal data: owner and manager only (not the read-only accountant).
  { methods: G, pattern: "/admin/exports/customers", permission: "customers.export" },
  { methods: G, pattern: "/admin/exports/orders", permission: "customers.export" },
  { methods: G, pattern: "/admin/exports/audience", permission: "customers.export" },
  { methods: G, pattern: "/admin/exports/*", permission: "reports.view" },
  { methods: ALL_WRITES, pattern: "/admin/reports/*", permission: "reports.view" },
  { methods: ALL_WRITES, pattern: "/admin/exports/*", permission: "reports.view" },

  // --- rewards and deals (lanes that may land later; kept here so they are closed by default) -----------------------
  { methods: ALL_WRITES, pattern: "/admin/rewards/settings", permission: "rewards.settings", action: "rewards.settings_changed" },
  { methods: ALL_WRITES, pattern: "/admin/rewards/settings/*", permission: "rewards.settings", action: "rewards.settings_changed" },
  { methods: ALL_WRITES, pattern: "/admin/rewards/*", permission: "rewards.adjust", action: "rewards.adjusted", money: { bodyKeys: ["amount", "delta", "points", "amount_cents"] } },
  { methods: ALL_WRITES, pattern: "/admin/loyalty/settings", permission: "rewards.settings", action: "rewards.settings_changed" },
  { methods: ALL_WRITES, pattern: "/admin/loyalty/*", permission: "rewards.adjust", action: "rewards.adjusted", money: { bodyKeys: ["amount", "delta", "points", "amount_cents"] } },
  { methods: ALL_WRITES, pattern: "/admin/deals-fees/*", permission: "deals.edit", action: "deals.changed", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/deals-fees", permission: "deals.edit", action: "deals.changed", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/deals/*", permission: "deals.edit", action: "deals.changed", money: {} },

  // --- reviews and testimonials (content lane): the queue holds customer ids and unpublished text, so reads need it too ----
  { methods: ["POST"], pattern: "/admin/reviews/:id", permission: "reviews.moderate", action: "reviews.moderated", target: { type: "review", param: "id" } },
  { methods: ["POST"], pattern: "/admin/testimonials/screen", permission: "reviews.moderate" },
  { methods: ["POST"], pattern: "/admin/testimonials/:id", permission: "reviews.moderate", action: "testimonials.changed", target: { type: "testimonial", param: "id" } },
  { methods: ["DELETE"], pattern: "/admin/testimonials/:id", permission: "reviews.moderate", action: "testimonials.deleted", target: { type: "testimonial", param: "id" } },
  { methods: ["POST"], pattern: "/admin/testimonials", permission: "reviews.moderate", action: "testimonials.created" },
  { methods: G, pattern: "/admin/reviews/*", permission: "reviews.moderate" },
  { methods: G, pattern: "/admin/reviews", permission: "reviews.moderate" },
  { methods: G, pattern: "/admin/testimonials/*", permission: "reviews.moderate" },
  { methods: G, pattern: "/admin/testimonials", permission: "reviews.moderate" },
  { methods: ALL_WRITES, pattern: "/admin/reviews/*", permission: "reviews.moderate" },
  { methods: ALL_WRITES, pattern: "/admin/reviews", permission: "reviews.moderate" },
  { methods: ALL_WRITES, pattern: "/admin/testimonials/*", permission: "reviews.moderate" },

  // --- customers -------------------------------------------------------------------------------------------------
  { methods: ALL_WRITES, pattern: "/admin/customers/*", permission: "customers.edit" },
  { methods: ALL_WRITES, pattern: "/admin/customers", permission: "customers.edit" },
  { methods: ALL_WRITES, pattern: "/admin/customer-groups/*", permission: "customers.edit" },

  // --- settings and access ----------------------------------------------------------------------------------------
  { methods: ALL_WRITES, pattern: "/admin/users/:id", permission: "settings.edit", selfParam: "id", action: "settings.user_changed", target: { type: "user", param: "id" } },
  { methods: ALL_WRITES, pattern: "/admin/users/*", permission: "settings.edit", action: "settings.user_changed" },
  { methods: ALL_WRITES, pattern: "/admin/invites/*", permission: "settings.edit", action: "settings.invite_changed" },
  { methods: ALL_WRITES, pattern: "/admin/invites", permission: "settings.edit", action: "settings.invite_changed" },
  { methods: ALL_WRITES, pattern: "/admin/api-keys/*", permission: "settings.edit", action: "settings.api_key_changed" },
  { methods: ALL_WRITES, pattern: "/admin/api-keys", permission: "settings.edit", action: "settings.api_key_changed" },
  { methods: ALL_WRITES, pattern: "/admin/stores/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/regions/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/tax-regions/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/tax-rates/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/shipping-options/*", permission: "settings.edit", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/shipping-profiles/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/fulfillment-sets/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/fulfillment-providers/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/sales-channels/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/currencies/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/notifications/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/rbac/*", permission: "staff.manage" },

  // --- writes on families the sections above do not name (kept explicit so the coverage test finds nothing unlisted) ------
  { methods: ALL_WRITES, pattern: "/admin/fulfillments", permission: "orders.fulfil", action: "orders.fulfillment_changed" },
  { methods: ALL_WRITES, pattern: "/admin/fulfillments/*", permission: "orders.fulfil", action: "orders.fulfillment_changed" },
  { methods: ALL_WRITES, pattern: "/admin/order-changes/*", permission: "orders.edit", money: {} },
  { methods: ALL_WRITES, pattern: "/admin/product-options", permission: "catalog.edit" },
  { methods: ALL_WRITES, pattern: "/admin/product-options/*", permission: "catalog.edit" },
  { methods: ALL_WRITES, pattern: "/admin/property-labels", permission: "catalog.edit" },
  { methods: ALL_WRITES, pattern: "/admin/property-labels/*", permission: "catalog.edit" },
  { methods: ALL_WRITES, pattern: "/admin/return-reasons", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/return-reasons/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/shipping-option-types", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/shipping-option-types/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/tax-providers/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/translations/*", permission: "settings.edit" },
  { methods: ALL_WRITES, pattern: "/admin/email/*", permission: "admin.write" },
  { methods: ALL_WRITES, pattern: "/admin/abandoned-carts/*", permission: "admin.write" },
  { methods: ALL_WRITES, pattern: "/admin/packing-list/*", permission: "orders.fulfil" },

  // --- reads: an EXPLICIT allow-list. A read nobody listed is owner-only (see matchRoute), so a new or plugin route can
  // never be open to every role by accident; the route-coverage unit test walks Medusa's, the plugin's and our own admin
  // routes and fails on any that match nothing here.
  { methods: G, pattern: "/admin/abandoned-carts", permission: "marketing.stats" },
  { methods: G, pattern: "/admin/email/*", permission: "marketing.stats" },
  { methods: G, pattern: "/admin/packing-list", permission: "orders.fulfil" },
  { methods: G, pattern: "/admin/packing-list/*", permission: "orders.fulfil" },
  // Content feed (read-only product facts for posts) and the post copy check, a dry run that writes nothing.
  { methods: G, pattern: "/admin/content/*", permission: "admin.read" },
  { methods: ["POST"], pattern: "/admin/content/compliance-check", permission: "admin.read", action: "content.compliance_checked" },
  { methods: G, pattern: "/admin/cashapp/*", permission: "payments.view" },
  { methods: G, pattern: "/admin/crypto/*", permission: "payments.view" },
  // Compare sizes (staff setting of the product page line): not part of the role-less reviewed reads.
  { methods: G, pattern: "/admin/deals-fees/compare-sizes", permission: "marketing.view", alsoRequires: ["marketing.stats"] },
  { methods: G, pattern: "/admin/deals-fees/cart-tip", permission: "marketing.view", alsoRequires: ["marketing.stats"] },
  { methods: G, pattern: "/admin/deals-fees/*", permission: "marketing.view" },
  { methods: G, pattern: "/admin/deals-fees", permission: "marketing.view" },
  { methods: G, pattern: "/admin/loyalty/settings", permission: "marketing.view" },
  { methods: G, pattern: "/admin/loyalty/summary", permission: "marketing.view" },
  { methods: G, pattern: "/admin/loyalty/*", permission: "customers.view" },
  { methods: G, pattern: "/admin/catalog-health", permission: "catalog.view" },
  { methods: G, pattern: "/admin/catalog-health/products/:id/image-alt", permission: "catalog.view" },
  { methods: G, pattern: "/admin/catalog-health/history", permission: "catalog.view" },
  { methods: G, pattern: "/admin/inventory-ops/low-stock", permission: "catalog.view" },
  { methods: G, pattern: "/admin/inventory-ops/low-stock/digest", permission: "catalog.view" },
  { methods: G, pattern: "/admin/inventory-ops/products/:product_id/stock", permission: "inventory.view" },
  // Histories expose staff identity and free text. New operation reads start behind the same restriction.
  { methods: G, pattern: "/admin/inventory-ops/*", permission: "inventory.history" },
  { methods: G, pattern: "/admin/lab-data/import", permission: "lab.read" },
  { methods: G, pattern: "/admin/lab-data/import/*", permission: "lab.read" },
  { methods: G, pattern: "/admin/lab-data/coa", permission: "lab.read" },
  { methods: G, pattern: "/admin/lab-data/coa/*", permission: "lab.read" },
  { methods: G, pattern: "/admin/lab-data/products", permission: "catalog.view" },
  { methods: G, pattern: "/admin/lab-data/products/:product_id", permission: "catalog.view" },
  // Only these reviewed catalogue reads share catalog.view. Future lab endpoints default to lab.read.
  { methods: G, pattern: "/admin/lab-data/vocabulary", permission: "catalog.view" },
  { methods: G, pattern: "/admin/lab-data/template.csv", permission: "catalog.view" },
  { methods: G, pattern: "/admin/lab-data/*", permission: "lab.read" },
  { methods: G, pattern: "/admin/products", permission: "catalog.view" },
  { methods: G, pattern: "/admin/products/*", permission: "catalog.view" },
  { methods: G, pattern: "/admin/payments", permission: "payments.view", alsoRequires: ["customers.view"] },
  { methods: G, pattern: "/admin/payments/*", permission: "payments.view", alsoRequires: ["customers.view"] },
  { methods: G, pattern: "/admin/lab-data", permission: "lab.read" },
  { methods: G, pattern: "/admin/listing-assistant", permission: "listing.read" },
  { methods: G, pattern: "/admin/listing-assistant/*", permission: "listing.read" },
  // Friend-referral programme terms and counts: closed to accounts with no role (they only reach the reviewed list).
  { methods: G, pattern: "/admin/rewards/settings/friends", permission: "marketing.view", alsoRequires: ["customers.view"] },
  { methods: G, pattern: "/admin/rewards/settings", permission: "marketing.view" },
  { methods: G, pattern: "/admin/rewards/settings/*", permission: "marketing.view" },
  { methods: G, pattern: "/admin/rewards/*", permission: "customers.view" },
  { methods: G, pattern: "/admin/uploads", permission: "uploads.read" },
  { methods: G, pattern: "/admin/uploads/*", permission: "uploads.read" },
  // Customer and order data: held by every role that read it through admin.read, and by the order desk.
  ...["orders", "draft-orders", "returns", "claims", "exchanges", "order-changes", "order-edits", "customers", "customer-groups", "notifications"].flatMap((family): RoutePolicy[] => [
    { methods: G, pattern: `/admin/${family}`, permission: "customers.view" },
    { methods: G, pattern: `/admin/${family}/*`, permission: "customers.view" },
  ]),
  // Fulfillments carry the delivery address; promotion rules, campaign budget usages and price-list rules can name exact
  // customer emails or ids. Price preferences hold a free `attribute`/`value` pair that staff may set to any context
  // key, a customer id or email included (access audit round 8, round 4). All need customers.view on top of admin.read,
  // so a role-less account (admin.read only) and the agent roles (no admin.read) are both refused.
  ...["fulfillments", "promotions", "campaigns", "price-lists", "price-preferences"].flatMap((family): RoutePolicy[] => [
    { methods: G, pattern: `/admin/${family}`, permission: "admin.read", alsoRequires: ["customers.view"] },
    { methods: G, pattern: `/admin/${family}/*`, permission: "admin.read", alsoRequires: ["customers.view"] },
  ]),
  // Medusa's own admin, split by lane so the agent roles read only their own: catalogue pieces, stock pieces, and the
  // ordinary screens and settings pages that hold no secrets (admin.read, which no agent role holds).
  ...[
    "product-variants", "product-options", "product-categories", "collections", "product-tags", "product-types",
    "sales-channels", "shipping-profiles",
  ].flatMap((family): RoutePolicy[] => [
    { methods: G, pattern: `/admin/${family}`, permission: "catalog.view" },
    { methods: G, pattern: `/admin/${family}/*`, permission: "catalog.view" },
  ]),
  // Reservations carry a staff id (created_by) and free text (description): they are history, like the movements route.
  { methods: G, pattern: "/admin/reservations", permission: "inventory.history" },
  { methods: G, pattern: "/admin/reservations/*", permission: "inventory.history" },
  ...["inventory-items", "stock-locations"].flatMap((family): RoutePolicy[] => [
    { methods: G, pattern: `/admin/${family}`, permission: "inventory.view" },
    { methods: G, pattern: `/admin/${family}/*`, permission: "inventory.view" },
  ]),
  // Staff users: the caller's own record is open to every signed-in role (owner decision 2026-12-04, staff self-read):
  // Medusa's handler reads only the caller's own user (actor id), and every screen asks who is signed in. This is a
  // narrow self rule, not admin.read. The list and detail reads carry every staff member's email, names and status, so
  // they need customers.view (role-less invitees and agent roles lack it).
  { methods: G, pattern: "/admin/users/me", permission: null },
  // The store record (owner question 75, answered 2026-12-05): every signed-in role reads it, as Medusa's Products screen
  // does: name, currencies and the default sales channel, region and location ids. A narrow rule like the own-account
  // read, not admin.read. The gate restricts the projection for callers without customers.view (read-projections.ts)
  // and strips the store's metadata for callers without admin.read. Writes stay settings.edit (owner); deeper /admin/stores/* reads
  // keep the admin.read entry further down.
  { methods: G, pattern: "/admin/stores", permission: null },
  { methods: G, pattern: "/admin/stores/:id", permission: null },
  { methods: G, pattern: "/admin/users", permission: "admin.read", alsoRequires: ["customers.view"] },
  { methods: G, pattern: "/admin/users/*", permission: "admin.read", alsoRequires: ["customers.view"] },
  // Medusa's global admin search returns order and customer emails, customer names and staff emails, pages through every
  // row with no query, and each order id it returns opens the order on the store API (access audit round 8). Every
  // method it answers needs customers.view on top of admin.read, like the staff user list.
  { methods: G, pattern: "/admin/search", permission: "admin.read", alsoRequires: ["customers.view"] },
  { methods: G, pattern: "/admin/search/*", permission: "admin.read", alsoRequires: ["customers.view"] },
  // Core families whose handlers forward the caller's field projection to query.graph with no allow-list, and whose
  // entities reach personal data through relations or links (access audit round 8 sweep): shipping options carry
  // `fulfillments` (delivery address, `order` link to the customer's order); fulfillment sets and their service zones
  // reach those shipping options; fulfillment providers reach stock locations, sales channels and their `orders`;
  // refund reasons carry `refunds` (amounts, notes, staff ids, payments); translations/entities queries any entity type
  // by name (`type=order` lists order ids, which open the order on the store API). They need customers.view on top of
  // admin.read, so a role-less account is refused; every assigned role that holds admin.read also holds customers.view.
  ...["shipping-options", "shipping-option-types", "fulfillment-sets", "fulfillment-providers", "refund-reasons", "translations"].flatMap((family): RoutePolicy[] => [
    { methods: G, pattern: `/admin/${family}`, permission: "admin.read", alsoRequires: ["customers.view"] },
    { methods: G, pattern: `/admin/${family}/*`, permission: "admin.read", alsoRequires: ["customers.view"] },
  ]),
  ...[
    "tax-rates", "tax-regions", "tax-providers", "regions", "currencies", "stores", "return-reasons",
    "locales", "feature-flags",
    "views", "layouts", "property-labels",
  ].flatMap((family): RoutePolicy[] => [
    { methods: G, pattern: `/admin/${family}`, permission: family === "views" || family === "layouts" || family === "property-labels" ? "admin.ui" : "admin.read" },
    { methods: G, pattern: `/admin/${family}/*`, permission: family === "views" || family === "layouts" || family === "property-labels" ? "admin.ui" : "admin.read" },
  ]),
  // A person's own saved screen layout is not store data
  { methods: ALL_WRITES, pattern: "/admin/views/*", permission: "admin.ui" },
  { methods: ALL_WRITES, pattern: "/admin/layouts/*", permission: "admin.ui" },
]

export type RouteMatch = {
  policy: RoutePolicy | null
  params: Record<string, string>
  /** Request path with ids replaced by :id, used for generic activity-log actions. */
  template: string
  /** The permission needed from the route alone (before body-key requirements). */
  permission: Permission | null
  mutating: boolean
}

/**
 * Path segments as the router sees them: query string dropped, percent-escapes decoded (Express routes on the decoded
 * path, so "/admin/%61ffiliates" reaches /admin/affiliates), empty segments dropped. A malformed escape keeps the raw
 * segment, which then matches nothing and falls to the closed default for writes.
 */
function split(path: string): string[] {
  return path
    .split("?")[0]
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment)
      } catch {
        return segment
      }
    })
}

function matchPattern(pattern: string, segments: string[]): Record<string, string> | null {
  const parts = pattern.split("/").filter(Boolean)
  const params: Record<string, string> = {}
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part === "*") {
      // trailing wildcard: needs at least the segments before it; matches zero or more after
      return i <= segments.length ? params : null
    }
    if (i >= segments.length) {
      return null
    }
    if (part.startsWith(":")) {
      params[part.slice(1)] = segments[i]
    } else if (part !== segments[i].toLowerCase()) {
      // Express routes case-insensitively, so literals are compared case-insensitively too
      return null
    }
  }
  return parts.length === segments.length ? params : null
}

const ID_SEGMENT = /^[a-z]{2,12}_[0-9A-Za-z]{8,}$/

/** "/admin/orders/order_01ABC.../fulfillments" -> "/admin/orders/:id/fulfillments" */
export function templateOf(path: string): string {
  const segments = split(path)
  return "/" + segments.map((s) => (ID_SEGMENT.test(s) ? ":id" : s)).join("/")
}

export function isMutating(method: string): boolean {
  return !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())
}

export function matchRoute(method: string, path: string, policies: readonly RoutePolicy[] = ROUTE_POLICIES): RouteMatch {
  const m = method.toUpperCase()
  const segments = split(path)
  const mutating = isMutating(m)
  for (const policy of policies) {
    if (!policy.methods.includes(m)) {
      continue
    }
    const params = matchPattern(policy.pattern, segments)
    if (params) {
      return { policy, params, template: templateOf(path), permission: policy.permission, mutating }
    }
  }
  return {
    policy: null,
    params: {},
    template: templateOf(path),
    // Fail closed both ways: an unlisted write needs admin.write (owner, manager), an unlisted read needs settings.edit
    // (owner only). Reads are only open to the other roles through an explicit entry above.
    permission: m === "OPTIONS" ? null : mutating ? "admin.write" : "settings.edit",
    mutating,
  }
}

/** True when any object key at any depth (arrays included, depth capped) is one of `keys`. */
export function bodyHasKey(body: unknown, keys: readonly string[], depth = 0): boolean {
  if (!body || typeof body !== "object" || depth > 6) {
    return false
  }
  if (Array.isArray(body)) {
    // A very long array is not scanned: treat it as carrying the key, so it needs the stricter permission
    return body.length > 200 || body.some((item) => bodyHasKey(item, keys, depth + 1))
  }
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    // The metadata form sends every key back, and most sizes hold an empty sale price: null sets no price.
    if ((keys.includes(k) && !(k === "sale_price" && v === null)) || bodyHasKey(v, keys, depth + 1)) {
      return true
    }
  }
  return false
}

/** True when any object key at any depth is `key` holding the string `value` (case-insensitive, depth and array size capped). */
export function bodyHasKeyValue(body: unknown, key: string, value: string, depth = 0): boolean {
  if (!body || typeof body !== "object" || depth > 6) {
    return false
  }
  if (Array.isArray(body)) {
    return body.length > 200 || body.some((item) => bodyHasKeyValue(item, key, value, depth + 1))
  }
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (k === key && typeof v === "string" && v.trim().toLowerCase() === value) {
      return true
    }
    if (bodyHasKeyValue(v, key, value, depth + 1)) {
      return true
    }
  }
  return false
}

/** Every permission this request needs: the route's own plus any raised by keys in the body. */
export function requiredPermissions(match: RouteMatch, body: unknown): Permission[] {
  const needed = new Set<Permission>()
  if (match.permission) {
    needed.add(match.permission)
  }
  for (const extra of match.policy?.alsoRequires ?? []) {
    needed.add(extra)
  }
  const raised = match.policy?.bodyKeyRequires
  if (raised) {
    for (const [key, permission] of Object.entries(raised)) {
      if (bodyHasKey(body, [key])) {
        needed.add(permission)
      }
    }
  }
  for (const [key, values] of Object.entries(match.policy?.bodyValueRequires ?? {})) {
    for (const [value, permission] of Object.entries(values)) {
      if (bodyHasKeyValue(body, key, value)) {
        needed.add(permission)
      }
    }
  }
  const action = body && typeof body === "object" ? (body as { action?: unknown }).action : undefined
  if (typeof action === "string" && match.policy?.actionRequires?.[action]) {
    needed.add(match.policy.actionRequires[action])
  }
  return [...needed]
}
