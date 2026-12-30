import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { maskOrderNumber } from "../../modules/affiliate/lib/commission"
import { RECOVERY_EXPORT_LINKS } from "./inventory"
import { toCsv } from "../../modules/affiliate/lib/csv"

export type Row = Record<string, any>
export type Snapshot = Record<string, Row[]>
export const EXCLUSIONS = [
  "Staff notes and internal moderation notes pending counsel approval",
  "Staff notifications and unreviewed notification templates or resource ownership require separate review",
  "Password hashes, OAuth tokens, provider credentials and internal payment diagnostics",
  "Internal erasure markers, suppression digests and recovery manifests",
  "Unlinked anonymous visitors and aggregate statistics without a customer reference",
  "Shared-browser visitor profiles and history without proven personal ownership",
  "Records for associated email aliases await separate identity review",
  "Payment account holders without an independently verified customer link await identity review",
  "Unreviewed metadata and staff-authored free text pending an approved disclosure policy",
  "Local payment-plugin records require a separate reviewed disclosure and retention response",
  "External provider records and offline archives require a separate owner response",
]

const PUBLIC_PAYMENT_KEYS = [
  "chain", "token", "amount", "amount_display", "decimals", "usd_cents", "quoted_at", "expires_at",
  "not_after", "tx_hash", "reference", "payment_notes", "recipient_name", "cashtag", "pay_url", "placed_at",
]
// Recipient ownership never proves purchase ownership or makes a staff alert a customer record.
// New templates and resource kinds require review before automatic disclosure. Auth notifications
// with email digests rather than independently inventoried resource ids remain excluded too.
const CUSTOMER_NOTIFICATION_RESOURCES = new Map<string, string>([
  ["out-for-delivery", "order"], ["delivery-window-changed", "order"],
  ["order-confirmation", "order"], ["order-cancelled", "order"],
  ["payment-received", "order"], ["order-shipped", "order"],
  ["order-delivered", "order"], ["order-refunded", "order"],
  ["cashapp-payment-reminder", "order"], ["abandoned-cart-1", "cart"],
  ["abandoned-cart-2", "cart"], ["welcome", "customer"],
  ["marketing-confirm", "email_preference"],
])
// Every section and nested relation is deliberately selected. New columns and metadata do not disclose
// themselves automatically. Staff-authored free text awaits DR3, even when its key sounds innocuous.
const COMMON = "id created_at updated_at deleted_at"
const FIELDS: Record<string, string> = {
  delivery_holds: "cart_id order_id zip start end day expires_at released_at eta",
  delivery_payments: "cart_id enabled zip start end day",
  delivery_notices: "order_id kind start end eta sent_at",
  customer: "email first_name last_name phone company_name has_account",
  customer_addresses: "customer_id company first_name last_name address_1 address_2 city country_code province postal_code phone is_default_shipping is_default_billing address_name",
  customer_group_memberships: "customer_id customer_group_id",
  pricing_rules: "attribute value price_id",
  pricing_list_rules: "attribute value price_list_id",
  pricing_preferences: "attribute value is_tax_inclusive",
  promotion_usage: "attribute_value used budget_id",
  promotion_targets: "value promotion_rule_id",
  order_addresses: "customer_id company first_name last_name address_1 address_2 city country_code province postal_code phone",
  orders: "customer_id email display_id custom_display_id status currency_code total subtotal item_total item_subtotal shipping_total shipping_subtotal tax_total discount_total credit_line_total canceled_at",
  carts: "customer_id email currency_code total subtotal item_total item_subtotal shipping_total shipping_subtotal tax_total discount_total credit_line_total completed_at",
  cart_credit_lines: "cart_id amount",
  order_summaries: "order_id version",
  inventory_reservations: "line_item_id inventory_item_id location_id quantity",
  loyalty_accounts: "customer_id store_credit_cents points_balance clawback_cents tier legacy_user_id",
  loyalty_ledger: "account_id delta_points delta_credit_cents delta_clawback_cents",
  loyalty_earnings: "account_id customer_id order_id order_display_id basis_cents rate_percent earned_cents target_cents applied_cents seq status paid_at release_at",
  loyalty_holds: "account_id customer_id cart_id amount_cents status order_id credit_line_id",
  affiliates: "name email customer_id status commission_rate_percent source terms_accepted_at applicant_website applicant_message",
  affiliate_codes: "affiliate_id code code_key active promotion_code",
  affiliate_referrals: "affiliate_id code_id code_key order_id cart_id order_display_id currency_code status basis_amount rate_percent accrued_amount commission_amount refunded_ratio paid_at eligible_at approved_at payout_id paid_out_amount clawback_settled_amount ordered_at",
  affiliate_payouts: "affiliate_id amount clawback_netted currency_code paid_on referral_count",
  affiliate_ledger: "affiliate_id referral_id payout_id kind amount currency_code",
  affiliate_attributions: "cart_id code_id code_key source first_seen_at last_seen_at",
  affiliate_click_days: "code_id affiliate_id day count",
  reviews: "customer_id product_id order_id rating original_body original_title display_name status report_count",
  review_reports: "review_id reason",
  testimonials: "source_review_id consent_confirmed published sort_order",
  email_preferences: "email customer_id marketing marketing_requested_at marketing_confirmed_at cart_reminders stock_alerts reorder_reminders source",
  stock_alerts: "email customer_id product_id variant_id status requested_at confirmed_at expires_at notified_at",
  abandoned_carts: "cart_id email customer_id currency_code item_count value_cents status stop_reason reminders_sent send_failures first_reminder_at last_reminder_at recovered_at recovered_order_id recovered_value_cents restored_cart_id",
  email_suppressions: "email reason",
  visitors: "customer_id first_seen_at last_seen_at session_count device_type browser os country region city first_seen_at last_seen_at linked_at first_utm_source first_utm_medium first_utm_campaign first_utm_term first_utm_content first_referrer first_landing_path last_utm_source last_utm_medium last_utm_campaign last_utm_term last_utm_content last_referrer last_landing_path fingerprint_id ip_hash ua_hash",
  visitor_events: "type order_id occurred_at value currency_code",
  order_changes: "order_id return_id claim_id exchange_id version change_type status requested_at confirmed_at declined_at canceled_at",
  order_item_versions: "order_id item_id version quantity fulfilled_quantity shipped_quantity delivered_quantity return_requested_quantity return_received_quantity return_dismissed_quantity written_off_quantity",
  order_shipping_versions: "order_id shipping_method_id version",
  order_transactions: "order_id amount currency_code",
  order_credit_lines: "order_id amount",
  order_change_actions: "order_id order_change_id version action amount",
  returns: "order_id status display_id received_at canceled_at",
  claims: "order_id type display_id refund_amount canceled_at",
  exchanges: "order_id display_id difference_due canceled_at",
  inventory_movements: "order_id inventory_item_id sku item_title reason source stocked_before stocked_after reserved_before reserved_after",
  payment_collections: "amount currency_code status authorized_amount captured_amount refunded_amount completed_at",
  payments: "amount currency_code provider_id payment_collection_id captured_at canceled_at",
  payment_sessions: "amount currency_code provider_id payment_collection_id status authorized_at",
  cashapp_payments: "reference payment_collection_id payment_session_id payment_id order_id cashtag amount_cents currency_code status expires_at placed_at customer_reported_name customer_reported_at customer_report_count report_grace_denied captured_at capture_id cashapp_txn_id canceled_at",
  cashapp_events: "cashapp_payment_id action actor_type",
  crypto_states: "payment_session_id payment_collection_id cart_id chain tx_hash amount status first_submitted_at verified_at completion_attempts flagged_at orphaned_at",
  crypto_slots: "chain token address amount dust usd_cents price_usd payment_session_id payment_collection_id quoted_at expires_at not_after hold_until",
  crypto_transactions: "chain tx_hash payment_session_id token address expected_amount received_amount status",
  account_holders: "email external_id",
  fulfillments: "provider_id location_id packed_at shipped_at delivered_at canceled_at",
  notifications: "to channel template status resource_type resource_id",
  staff_audit: "action outcome target_type target_id",
}
const NESTED_FIELDS: Record<string, string> = {
  shipping_address: FIELDS.order_addresses,
  billing_address: FIELDS.order_addresses,
  delivery_address: FIELDS.order_addresses,
  items: "item_id product_id variant_id title subtitle product_title variant_title sku thumbnail quantity unit_price total subtotal tax_total discount_total fulfilled_quantity shipped_quantity delivered_quantity",
  item: "product_id variant_id title product_title variant_title quantity unit_price",
  shipping_method: "name amount is_tax_inclusive shipping_option_id",
  shipping_methods: "name amount is_tax_inclusive shipping_option_id",
  tax_lines: "code name rate tax_rate_id",
  adjustments: "code amount promotion_id",
  captures: "amount payment_id",
  refunds: "amount payment_id refund_reason_id",
  claim_items: "item_id quantity reason",
  additional_items: "item_id quantity unit_price",
  labels: "tracking_number tracking_url label_url",
}
const RELATIONS: Record<string, string[]> = {
  orders: ["shipping_address", "billing_address", "items", "shipping_methods"],
  carts: ["shipping_address", "billing_address", "items", "shipping_methods"],
  items: ["tax_lines", "adjustments"], item: ["tax_lines", "adjustments"],
  shipping_methods: ["tax_lines", "adjustments"], shipping_method: ["tax_lines", "adjustments"],
  payments: ["captures", "refunds"],
  order_item_versions: ["item"], order_shipping_versions: ["shipping_method"],
  returns: ["items"], claims: ["claim_items", "additional_items"], exchanges: ["additional_items"],
  fulfillments: ["delivery_address", "items", "labels"],
}
function pick(row: Row, keys: string[]): Row {
  return Object.fromEntries(keys.filter((key) => row[key] !== undefined).map((key) => [key, row[key]]))
}
function sectionView(row: Row, section: string): Row {
  const view = pick(row, `${COMMON} ${FIELDS[section] ?? NESTED_FIELDS[section] ?? ""}`.split(" "))
  for (const relation of RELATIONS[section] ?? []) {
    if (row[relation] != null) view[relation] = Array.isArray(row[relation]) ? row[relation].map((item: Row) => sectionView(item, relation)) : sectionView(row[relation], relation)
  }
  return view
}
// JSON eligibility lists can mix subjects. Export only exact ids or the verified primary address,
// never the raw list or associated-but-unverified alias values.
export function pricingSubjectValues(snapshot: Snapshot, value: unknown): string[] {
  const customer = snapshot.customer?.[0]
  const email = customer?.email?.trim().toLowerCase()
  const values: string[] = []
  const collect = (entry: unknown) => {
    if (typeof entry === "string") {
      if (entry === customer?.id || (email && entry.trim().toLowerCase() === email)) values.push(entry)
    } else if (Array.isArray(entry)) entry.forEach(collect)
    else if (entry && typeof entry === "object") Object.values(entry).forEach(collect)
  }
  collect(value)
  return [...new Set(values)]
}

export function reporterKeys(customerId: string): string[] {
  return ["verified", "customer"].map((kind) => `${kind === "verified" ? "v" : "c"}:${createHash("sha256").update(`rf-review-report:${kind}:${customerId}`).digest("hex").slice(0, 32)}`)
}
export function exportBundle(snapshot: Snapshot) {
  const data: Snapshot = {}
  const customerId = snapshot.customer?.[0]?.id
  const primaryEmail = snapshot.customer?.[0]?.email?.trim().toLowerCase()
  const ownAccountHolders = new Set((snapshot.account_holder_links ?? [])
    .filter((row) => customerId && row.customer_id === customerId)
    .map((row) => row.id).filter((id) => typeof id === "string" && !!id))
  const ownedNotificationIds = (rows: Row[] = []) => new Set(rows.filter((row) =>
    customerId && (row.customer_id === customerId || (!row.customer_id && primaryEmail && row.email?.trim().toLowerCase() === primaryEmail))
  ).map((row) => row.id).filter((id) => typeof id === "string" && !!id))
  const notificationResources = new Map<string, Set<string>>([
    ["customer", new Set(customerId ? [customerId] : [])],
    ["order", ownedNotificationIds(snapshot.orders)],
    ["cart", ownedNotificationIds(snapshot.carts)],
    ["email_preference", ownedNotificationIds(snapshot.email_preferences)],
  ])
  const customerNotification = (row: Row) => !!primaryEmail && row.to?.trim().toLowerCase() === primaryEmail &&
    CUSTOMER_NOTIFICATION_RESOURCES.get(row.template) === row.resource_type &&
    typeof row.resource_id === "string" && !!notificationResources.get(row.resource_type)?.has(row.resource_id)
  // Inventory also holds internal markers. Only a raw address owned by this requester grants disclosure.
  const customerSuppression = (row: Row) => typeof row.email === "string" &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email.trim()) && row.email.trim().toLowerCase() === primaryEmail
  const reports = reporterKeys(customerId ?? "")
  const ownAffiliates = new Set((snapshot.affiliates ?? []).map((row) => row.id))
  // Inventory proves account ownership or an exact verified guest match. Only those records grant links.
  const ownCodes = new Set((snapshot.affiliate_codes ?? []).filter((row) => ownAffiliates.has(row.affiliate_id)).map((row) => row.id))
  const ownOrders = new Set((snapshot.orders ?? []).filter((row) => !row.customer_id || row.customer_id === customerId).map((row) => row.id))
  const ownCarts = new Set((snapshot.carts ?? []).filter((row) => !row.customer_id || row.customer_id === customerId).map((row) => row.id))
  for (const [section, rows] of Object.entries(snapshot)) {
    if (!FIELDS[section] && section !== "auth_identities") continue
    const visible = section === "visitors" ? [] : section === "email_suppressions" ? rows.filter(customerSuppression) : section === "account_holders" ? rows.filter((row) => ownAccountHolders.has(row.id)) : section === "visitor_events" ? rows.filter((row) => row.type === "purchase" && ownOrders.has(row.order_id)) : section === "notifications" ? rows.filter(customerNotification) : section === "review_reports" ? rows.filter((row) => reports.includes(row.reporter_key)) : section === "affiliate_attributions" ? rows.filter((row) => ownCarts.has(row.cart_id)) : section === "affiliate_payouts" ? rows.filter((row) => ownAffiliates.has(row.affiliate_id)) : rows
    data[section] = visible.map((row) => {
      if (section === "auth_identities") {
        return {
          ...pick(row, COMMON.split(" ")),
          provider_identities: (row.provider_identities ?? []).map((identity: Row) => ({
            ...pick(identity, ["id", "provider", "entity_id", "created_at", "updated_at"]),
            user_metadata: pick(identity.user_metadata ?? {}, ["email", "email_verified", "given_name", "family_name", "first_name", "last_name", "name", "is_private_email"]),
          })),
          verifications: (row.verifications ?? []).map((entry: Row) => pick(entry, ["id", "entity_id", "entity_type", "requested_at", "verified_at", "created_at", "updated_at"])),
          mfa_factors: (row.mfa_factors ?? []).map((entry: Row) => pick(entry, ["id", "provider", "created_at", "updated_at"])),
        }
      }
      const view = sectionView(row, section)
      if (section === "loyalty_accounts") view.points_balance = row.store_credit_cents
      if (section === "loyalty_ledger") view.delta_points = row.delta_credit_cents
      if (section === "abandoned_carts") {
        for (const link of RECOVERY_EXPORT_LINKS) {
          const owned = link.parent === "orders" ? ownOrders : ownCarts
          if (!owned.has(row[link.field])) for (const field of [link.field, ...link.dependent]) delete view[field]
        }
      }
      if (section === "pricing_list_rules") {
        view.value = pricingSubjectValues(snapshot, row.value)
      }
      if (section === "affiliate_referrals") {
        // A buyer sees only that a referral exists on their order, when, and a masked order number. Commission,
        // rate, basis, payout and status belong to the affiliate: they are never part of the buyer's export.
        if (!ownAffiliates.has(row.affiliate_id)) {
          return { ...pick(row, ["id", "created_at", "ordered_at"]), order_number: maskOrderNumber(row.order_display_id) }
        }
        if (!ownOrders.has(row.order_id)) {
          delete view.order_id
          delete view.order_display_id
          view.order_number = maskOrderNumber(row.order_display_id)
        }
        if (!ownCarts.has(row.cart_id)) delete view.cart_id
      }
      if (section === "affiliate_attributions" && !ownCodes.has(row.code_id)) {
        delete view.code_id
        delete view.code_key
      }
      if (section === "affiliate_ledger" && !ownAffiliates.has(row.affiliate_id)) {
        delete view.affiliate_id
        delete view.payout_id
      }
      if (section === "reviews" && !row.moderated_by) Object.assign(view, pick(row, ["body", "title"]))
      if (["payments", "payment_sessions"].includes(section)) view.data = pick(row.data ?? {}, PUBLIC_PAYMENT_KEYS)
      if (section === "cashapp_events") view.details = pick(row.details ?? {}, ["reported_name", "amount_cents", "grace_allowed"])
      return view
    })
  }
  return { version: 1, generated_at: new Date().toISOString(), exclusions: EXCLUSIONS, data }
}

export function bundleCsv(bundle: ReturnType<typeof exportBundle>): string {
  const rows: unknown[][] = [["manifest", "", "version", bundle.version], ["manifest", "", "generated_at", bundle.generated_at]]
  for (const exclusion of bundle.exclusions) rows.push(["manifest", "", "exclusions", exclusion])
  for (const [section, entries] of Object.entries(bundle.data)) {
    if (!entries.length) rows.push([section, "", "count", 0])
    for (const entry of entries) {
      for (const [field, value] of Object.entries(entry)) {
        rows.push([section, entry.id ?? "", field, value && typeof value === "object" ? JSON.stringify(value) : value ?? ""])
      }
    }
  }
  return toCsv(["section", "row_id", "field", "value"], rows)
}

export function previewDigest(snapshot: Snapshot): string {
  return createHash("sha256").update(JSON.stringify(Object.fromEntries(Object.entries(snapshot).filter(([section]) => section !== "staff_audit")))).digest("hex")
}
export function anonymisedReference(customer: string, secret: string): string {
  return `anon_${createHmac("sha256", secret).update(`data-request-reference:${customer}`).digest("hex").slice(0, 32)}`
}
type Binding = { actor: string; customer: string; digest: string }
export function signPreview(input: Binding & { expires: number }, secret: string): string {
  const body = Buffer.from(JSON.stringify({ ...input, purpose: "data-request-delete-v1" })).toString("base64url")
  return `${body}.${createHmac("sha256", secret).update(`data-request-preview:${body}`).digest("base64url")}`
}
export function verifyPreview(token: string, input: Binding, secret: string, now = Date.now()): boolean {
  try {
    if (token.length > 1500) return false
    const [body, signature, extra] = token.split(".")
    if (extra !== undefined || !signature) return false
    const expected = createHmac("sha256", secret).update(`data-request-preview:${body}`).digest("base64url")
    if (expected.length !== signature.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return false
    const payload = JSON.parse(Buffer.from(body, "base64url").toString())
    return payload.purpose === "data-request-delete-v1" && payload.actor === input.actor && payload.customer === input.customer && payload.digest === input.digest && payload.expires > now && payload.expires <= now + 15 * 60_000
  } catch {
    return false
  }
}


// Immutable ledger metadata is a closed financial schema, not a bag of nominally safe field names.
export function isFinancialLedgerMetadata(value: unknown): boolean {
  if (value == null) return true
  if (typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false
  return Object.entries(value).every(([field, entry]) => {
    if (["order_id", "cart_id", "earning_id"].includes(field)) {
      const prefix = field === "earning_id" ? "loyern" : field.replace("_id", "")
      return entry == null || (typeof entry === "string" && new RegExp(`^${prefix}_[A-Za-z0-9_-]+$`).test(entry))
    }
    if (field === "order_display_id") return entry == null || ((typeof entry === "number" || typeof entry === "string") && /^[0-9]+$/.test(String(entry)))
    return ["earned_cents", "target_cents", "step", "amount_cents"].includes(field) && typeof entry === "number" && Number.isSafeInteger(entry)
  })
}
