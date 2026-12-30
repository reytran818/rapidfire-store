import { createHash } from "node:crypto"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { isLegacyOrder } from "../email/order-view"
import { suppressionHash } from "../email/suppression-hash"
import { isFinancialLedgerMetadata, reporterKeys, pricingSubjectValues } from "./privacy"
import { recordKey } from "./erasure-state"
import { allowErasureWrites } from "./writer-guard"
import { SOURCES } from "./inventory"
import { ipKeysOfRows, purgeErasedIpInfo } from "../visitor-tracking/ip-info"
import type { Row, Snapshot } from "./privacy"

export type Scope = { resolve(key: string): any }
export class DataRequestError extends Error {}
export function requestSettings(env: Record<string, string | undefined> = process.env) {
  return {
    export_enabled: env.DATA_REQUEST_EXPORT_ENABLED === "true",
    // No switch can bypass the unsupported local-plugin and reward entitlement treatments.
    // Re-enable only after the approved inventory, writers and retention are implemented.
    deletion_enabled: false,
    staff_notes_included: false,
  }
}
const ids = (rows: Row[] = []) => [...new Set(rows.map((row) => row.id).filter(Boolean))]
const unique = (rows: Row[]) => [...new Map(rows.map((row) => [row.id, row])).values()].sort((a, b) => String(a.id).localeCompare(String(b.id)))
const escapeLike = (email: string) => email.replace(/[\\%_]/g, "\\$&")
// Reviewed against the installed core DML. The regression suite requires every stored column and FK,
// so a core upgrade cannot silently discard an ownership or personal-data field from inventory.
const ORDER_FIELDS: Record<string, string> = {
  Orders: "id display_id custom_display_id region_id customer_id version sales_channel_id status is_draft_order email currency_code locale no_notification metadata canceled_at shipping_address_id billing_address_id created_at updated_at deleted_at",
  Returns: "id order_version display_id status location_id no_notification refund_amount created_by metadata requested_at received_at canceled_at order_id exchange_id claim_id raw_refund_amount created_at updated_at deleted_at",
  OrderClaims: "id order_version display_id type no_notification refund_amount created_by canceled_at metadata order_id return_id raw_refund_amount created_at updated_at deleted_at",
  OrderExchanges: "id order_version display_id no_notification difference_due allow_backorder created_by metadata canceled_at order_id return_id raw_difference_due created_at updated_at deleted_at",
}
function orderSelection(entity: string, relations: string[]): string[] | undefined {
  if (!ORDER_FIELDS[entity]) return undefined
  // Paginated order repositories add child fields for select-in loading. Without explicit root fields,
  // even a default query can lose the stored status, ownership and metadata. Select reviewed columns
  // including relation foreign keys; public export still uses its own allowlist.
  const fields = ORDER_FIELDS[entity].split(" ")
  return [...new Set([...fields, "total", ...relations.map((relation) => `${relation}.*`)])]
}

// withDeleted matters: a soft-deleted row still holds personal data. No fixed export limit is allowed.
export async function allRows(scope: Scope, module: string, entity: string, filters: Row, relations: string[] = []): Promise<Row[]> {
  const service = scope.resolve(module)
  const method = `listAndCount${entity}`
  if (typeof service[method] !== "function") throw new DataRequestError("Data inventory unavailable")
  const rows: Row[] = []
  let total = 0
  do {
    let page: Row[], count: number
    try {
      const select = module === "order" ? orderSelection(entity, relations) : undefined
      const result = await service[method](filters, { take: 200, skip: rows.length, order: { id: "ASC" }, relations, withDeleted: true, ...(select ? { select } : {}) })
      page = result[0]
      count = result[1]
    } catch {
      throw new DataRequestError(`Data inventory unavailable: ${module}.${method}`)
    }
    total = count
    if (!page.length && rows.length < total) throw new DataRequestError("Data inventory changed; run a fresh preview")
    rows.push(...page)
  } while (rows.length < total)
  return unique(rows)
}

export async function loadSnapshot(scope: Scope, selector: { customer_id?: string; email?: string }): Promise<Snapshot> {
  try {
    const email = selector.email?.trim().toLowerCase()
    if (!!selector.customer_id === !!email) throw new DataRequestError("Choose a customer id or verified email")
    const found = await allRows(scope, "customer", "Customers", selector.customer_id ? { id: selector.customer_id } : { email: { $ilike: escapeLike(email!) } })
    // Checkout as a guest creates a `has_account=false` twin carrying the same address, and its orders and carts
    // carry the twin's id. A lookup by address therefore matches the account AND its twins: the account is the subject
    // (exactly one), and twins with the exact same address are inventoried below alongside it.
    const exactEmail = (row: Row) => typeof row.email === "string" && row.email.trim().toLowerCase() === email
    const customers = selector.customer_id ? found : found.filter((row) => row.has_account !== false || (!found.some((other) => other.has_account !== false) && exactEmail(row)))
    if (customers.length !== 1) throw new DataRequestError("Customer lookup must match exactly one account; use the verified customer id")
    const customer = customers[0]
    const snapshot: Snapshot = { customer: [customer] }
    const recovery = await allRows(scope, "emailLifecycle", "EmailSuppressions", { email: recordKey(customer.id, "recovery") })
    let manifest: Record<string, string[]> = {}
    if (recovery.length) {
      try {
        manifest = JSON.parse(recovery[0].source)
        if (!manifest || Array.isArray(manifest) || Object.values(manifest).some((targets) => !Array.isArray(targets) || targets.some((id) => typeof id !== "string" || !id))) throw new Error("Invalid manifest")
      }
      catch { throw new DataRequestError("Erasure recovery manifest unavailable") }
    }
    const accountEmail = typeof customer.email === "string" ? customer.email.trim().toLowerCase() : null
    const byEmail = accountEmail ? { email: { $ilike: escapeLike(accountEmail) } } : null
    const byCustomer = { customer_id: customer.id }
    // Guest twins: other customers with `has_account=false` and exactly this address (never another account).
    const twins = accountEmail && customer.has_account !== false
      ? (await allRows(scope, "customer", "Customers", { email: { $ilike: escapeLike(accountEmail) } })).filter((row) => row.id !== customer.id && row.has_account === false && typeof row.email === "string" && row.email.trim().toLowerCase() === accountEmail)
      : []
    const twinIds = twins.map((row) => row.id as string)
    for (const section of ["orders", "carts"]) {
      const source = SOURCES.find((entry) => entry.section === section)!
      snapshot[section] = await allRows(scope, source.module, source.entity, byCustomer, source.relations)
      if (twinIds.length) {
        const twinRows = await allRows(scope, source.module, source.entity, { customer_id: twinIds }, source.relations)
        snapshot[section] = unique([...snapshot[section], ...twinRows.filter((row) => typeof row.email === "string" && row.email.trim().toLowerCase() === accountEmail)])
      }
      if (byEmail) {
        // Email does not grant access to another account's rows. Only unattached guest records are included.
        const guests = await allRows(scope, source.module, source.entity, { ...byEmail, customer_id: null }, source.relations)
        snapshot[section] = unique([...snapshot[section], ...guests.filter((row) => !row.customer_id && row.email?.trim().toLowerCase() === accountEmail)])
      }
    }
    // Applications have no customer link. Inventory exact verified account-email matches before children.
    snapshot.affiliates = await allRows(scope, "affiliate", "Affiliates", byCustomer)
    if (byEmail) {
      const applications = await allRows(scope, "affiliate", "Affiliates", byEmail)
      if (applications.some((row) => row.customer_id && row.customer_id !== customer.id)) throw new DataRequestError("Email is linked to another account; identity review is required")
      snapshot.affiliates = unique([...snapshot.affiliates, ...applications.filter((row) => row.email?.trim().toLowerCase() === accountEmail)])
    }
    // Recovery holds only ids, and is read before dependent lookups. Missing hard-deleted children are safe.
    for (const source of SOURCES) {
      const targets = manifest[source.section]
      if (!targets?.length) continue
      const recovered = await allRows(scope, source.module, source.entity, { id: targets }, source.relations)
      snapshot[source.section] = unique([...(snapshot[source.section] ?? []), ...recovered])
    }
    const query = scope.resolve("query")
    const linkedOrders = ids(snapshot.orders).length ? (await query.graph({
      entity: "order", fields: ["id", "cart.id", "payment_collections.id", "fulfillments.id"], filters: { id: ids(snapshot.orders) }, pagination: { take: null }, withDeleted: true,
    })).data as Row[] : []
    const linkedCartIds = ids(linkedOrders.flatMap((order) => order.cart ? [order.cart] : []))
    if (linkedCartIds.length) snapshot.carts = unique([...snapshot.carts, ...await allRows(scope, "cart", "Carts", { id: linkedCartIds }, SOURCES.find((source) => source.section === "carts")!.relations)])
    if (snapshot.carts.some((cart) => cart.customer_id && cart.customer_id !== customer.id && !twinIds.includes(cart.customer_id))) throw new DataRequestError("Linked cart belongs to another account; identity review is required")
    const linkedCarts = ids(snapshot.carts).length ? (await query.graph({
      entity: "cart", fields: ["id", "payment_collection.id"], filters: { id: ids(snapshot.carts) }, pagination: { take: null }, withDeleted: true,
    })).data as Row[] : []
    snapshot.collection_links = unique([...linkedOrders.flatMap((order) => order.payment_collections ?? []), ...linkedCarts.flatMap((cart) => cart.payment_collection ? [cart.payment_collection] : [])])
    snapshot.fulfillment_links = unique(linkedOrders.flatMap((order) => order.fulfillments ?? []))
    snapshot.staff_targets = [...snapshot.customer, ...snapshot.orders]
    snapshot.order_line_links = unique([...(snapshot.orders ?? []).flatMap((row) => row.items ?? []), ...(snapshot.carts ?? []).flatMap((row) => row.items ?? [])])
    for (const source of SOURCES) {
      if (["orders", "carts", "affiliates", "pricing_list_rules"].includes(source.section)) continue
      const parents = source.parentField ? [...new Set((snapshot[source.parent] ?? []).map((row) => row[source.parentField!]).filter((value): value is string => typeof value === "string" && !!value))] : ids(snapshot[source.parent])
      const filters = source.section === "auth_identities" ? { app_metadata: { customer_id: customer.id } } : { [source.field]: parents }
      snapshot[source.section] = unique([...(snapshot[source.section] ?? []), ...(parents.length ? await allRows(scope, source.module, source.entity, filters, source.relations) : [])])
    }
    // Return deliveries are a different module link from the parent's outbound fulfillments.
    // Retention applies even to canceled/soft-deleted returns and detached financial profiles.
    if (ids(snapshot.returns).length) {
      const returned = (await query.graph({ entity: "return", fields: ["id", "fulfillments.id"], filters: { id: ids(snapshot.returns) }, pagination: { take: null }, withDeleted: true })).data as Row[]
      const deliveries = ids(returned.flatMap((row) => row.fulfillments ?? []))
      if (deliveries.length) snapshot.fulfillments = unique([...snapshot.fulfillments, ...await allRows(scope, "fulfillment", "Fulfillments", { id: deliveries }, SOURCES.find((source) => source.section === "fulfillments")!.relations)])
    }
    // Historical versions can have line ids no longer in the current order. Reservations on those
    // versions still link to the subject and must not be missed by a completed-order preview.
    const historicalLineIds = ids((snapshot.order_item_versions ?? []).flatMap((row) => row.item ? [row.item] : row.item_id ? [{ id: row.item_id }] : []))
    if (historicalLineIds.length) snapshot.inventory_reservations = unique([...snapshot.inventory_reservations, ...await allRows(scope, "inventory", "ReservationItems", { line_item_id: historicalLineIds })])
    // Guests and legacy module rows can be linked only by their address. Exact case-folding, never aliases.
    // The entity names come from SOURCES, so a rename there cannot leave this lookup behind.
    for (const section of ["email_preferences", "abandoned_carts", "stock_alerts"]) {
      const { entity } = SOURCES.find((source) => source.section === section)!
      if (!byEmail) continue
      const matched = await allRows(scope, "emailLifecycle", entity, byEmail)
      if (matched.some((row) => row.customer_id && row.customer_id !== customer.id && !twinIds.includes(row.customer_id as string))) throw new DataRequestError("Email is linked to another account; identity review is required")
      snapshot[section] = unique([...snapshot[section], ...matched])
    }
    // Scalar personal pricing selectors use the same exact profile email as promotions. JSON lists
    // are scanned only in person-named attributes and redacted to the matching subject on export.
    for (const [section, entity] of [["pricing_rules", "PriceRules"], ["pricing_preferences", "PricePreferences"]]) {
      if (accountEmail) snapshot[section] = unique([...snapshot[section], ...await allRows(scope, "pricing", entity, { value: { $ilike: escapeLike(accountEmail) } })])
    }
    snapshot.pricing_list_rules = unique([...(snapshot.pricing_list_rules ?? []), ...(await allRows(scope, "pricing", "PriceListRules", { attribute: ["customer_id", "email", "customer.email"] })).filter((row) => pricingSubjectValues(snapshot, row.value).length > 0)])
    snapshot.email_suppressions = accountEmail ? await allRows(scope, "emailLifecycle", "EmailSuppressions", { email: [accountEmail, suppressionHash(accountEmail)] }) : []
    if (accountEmail) snapshot.promotion_usage = unique([...snapshot.promotion_usage, ...await allRows(scope, "promotion", "CampaignBudgetUsages", { attribute_value: { $ilike: escapeLike(accountEmail) } })])
    if (accountEmail) snapshot.promotion_targets = unique([...snapshot.promotion_targets, ...await allRows(scope, "promotion", "PromotionRuleValues", { value: { $ilike: escapeLike(accountEmail) } })])
    // Linked identities expose aliases even when user_metadata is empty. Counts inventory their
    // notification records, but disclosure and erasure await separate alias identity review.
    snapshot.notifications = []
    for (const email of subjectEmails(snapshot)) {
      snapshot.notifications = unique([...snapshot.notifications, ...await allRows(scope, "notification", "Notifications", { to: { $ilike: escapeLike(email) } })])
    }
    snapshot.account_holders = accountEmail ? await allRows(scope, "payment", "AccountHolders", byEmail!) : []
    const linkedCustomer = (await query.graph({ entity: "customer", fields: ["id", "account_holders.id"], filters: { id: [customer.id] }, pagination: { take: null }, withDeleted: true })).data as Row[]
    // Email and recovery candidates remain in inventory, but neither proves disclosure ownership.
    // Rebuild evidence from the module link on every snapshot, never from a recovery manifest or
    // holder metadata. Keep it separate from provider rows and outside the public field allowlist.
    const holderIds = ids(linkedCustomer.filter((row) => row.id === customer.id).flatMap((row) => row.account_holders ?? []))
    snapshot.account_holder_links = holderIds.map((id) => ({ id, customer_id: customer.id }))
    if (holderIds.length) snapshot.account_holders = unique([...snapshot.account_holders, ...await allRows(scope, "payment", "AccountHolders", { id: holderIds })])
    snapshot.order_addresses = await allRows(scope, "order", "OrderAddresses", { $or: [byCustomer, { id: ids(snapshot.orders.flatMap((order) => [order.shipping_address, order.billing_address].filter(Boolean))) }] })
    for (const [section, module, entity] of [["order_addresses", "order", "OrderAddresses"], ["notifications", "notification", "Notifications"], ["account_holders", "payment", "AccountHolders"]]) {
      if (manifest[section]?.length) snapshot[section] = unique([...snapshot[section], ...await allRows(scope, module, entity, { id: manifest[section] })])
    }
    // Reports the customer made on other reviews are personal data too.
    const reportKeys = ["verified", "customer"].map((kind) => `${kind === "verified" ? "v" : "c"}:${createHash("sha256").update(`rf-review-report:${kind}:${customer.id}`).digest("hex").slice(0, 32)}`)
    snapshot.review_reports = unique([...snapshot.review_reports, ...await allRows(scope, "review", "ReviewReports", { reporter_key: reportKeys })])
    snapshot.affiliate_click_days = ids(snapshot.affiliates).length ? await allRows(scope, "affiliate", "AffiliateClickDays", { affiliate_id: ids(snapshot.affiliates) }) : []
    snapshot.staff_audit = await allRows(scope, "staff", "StaffAuditEntries", { target_id: ids(snapshot.staff_targets) })
    let bridge: any
    try { bridge = scope.resolve("octocartBridge") } catch { /* Dormant plugin has no service registration. */ }
    if (typeof bridge?.scopeKey === "string") snapshot.plugin_review = [{ id: "local-payment-plugin-treatment" }]
    delete snapshot.collection_links
    delete snapshot.fulfillment_links
    delete snapshot.staff_targets
    delete snapshot.order_line_links
    return snapshot
  } catch (error) {
    if (error instanceof DataRequestError) throw error
    // Module errors can contain query values. Never propagate them to Medusa's error handler or logger.
    throw new DataRequestError("Data inventory unavailable; no request was completed")
  }
}

export function subjectEmails(snapshot: Snapshot): string[] {
  const providers = (snapshot.auth_identities ?? []).flatMap((row) => row.provider_identities ?? [])
  const verifications = (snapshot.auth_identities ?? []).flatMap((row) => row.verifications ?? [])
  return [...new Set([
    ...(snapshot.customer ?? []).map((row) => row.email),
    ...providers.map((row) => row.user_metadata?.email),
    ...providers.filter((row) => row.provider === "emailpass").map((row) => row.entity_id),
    ...verifications.filter((row) => row.entity_type === "email").map((row) => row.entity_id),
  ].filter((email): email is string => typeof email === "string" && !!email.trim()).map((email) => email.trim().toLowerCase()))]
}

const meaningful = (value: any) => value !== null && value !== undefined && (typeof value !== "object" || Object.keys(value).length > 0)
const safeLedgerReasons = new Set(["friend_earned", "friend_reversed", "earned", "earn_reversed", "redeemed", "redeem_restored", "import", "imported", "legacy_import", "accrual", "refund", "cancellation", "recalculated", "payout", "clawback"])
export function deletionBlockers(snapshot: Snapshot): string[] {
  const blockers: string[] = []
  if (["delivery_holds", "delivery_payments", "delivery_notices"].some(section => snapshot[section]?.length)) blockers.push("Delivery windows and payment promises require an approved enforceable retention or archive policy")
  // No age, status or env switch proves a delivery receipt is archived with its required fields.
  // Keep these records intact until an approved retention mechanism is implemented and verified.
  if (snapshot.order_addresses?.length || snapshot.fulfillments?.length || snapshot.orders?.some((row) => row.shipping_address || row.billing_address || row.shipping_address_id || row.billing_address_id) || snapshot.carts?.some((row) => row.completed_at && (row.shipping_address || row.billing_address || row.shipping_address_id || row.billing_address_id))) blockers.push("Delivery receipts and addresses require an approved enforceable retention or archive policy")
  const primaryEmail = snapshot.customer?.[0]?.email?.trim().toLowerCase()
  const associatedEmails = [...(snapshot.orders ?? []), ...(snapshot.carts ?? []), ...(snapshot.email_preferences ?? []), ...(snapshot.abandoned_carts ?? []), ...(snapshot.affiliates ?? []), ...(snapshot.account_holders ?? []), ...(snapshot.auth_identities ?? []).flatMap((row) => (row.provider_identities ?? []).map((identity: Row) => identity.user_metadata ?? {}))]
  if (subjectEmails(snapshot).some((email) => email !== primaryEmail) || associatedEmails.some((row) => row.email && !(row.name === "Deleted customer" && row.status === "paused" && !row.customer_id && /^anon_[a-f0-9]{32}@example\.com$/.test(row.email)) && row.email.trim().toLowerCase() !== primaryEmail)) blockers.push("Associated email aliases require identity review before suppression")
  if (snapshot.auth_identities?.some((row) => row.app_metadata?.user_id)) blockers.push("An authentication identity also grants staff access; review its separation first")
  if (snapshot.orders?.some((row) => !["completed", "canceled", "archived"].includes(row.status))) blockers.push("Open orders must be resolved before anonymisation")
  // A terminal parent order does not resolve a return, change, claim or exchange. Claims and
  // exchanges have no reliable terminal status in core, so uncanceled records require review.
  if (snapshot.order_changes?.some((row) => !["confirmed", "declined", "canceled"].includes(row.status)) ||
      snapshot.returns?.some((row) => !["received", "canceled"].includes(row.status)) ||
      [...(snapshot.claims ?? []), ...(snapshot.exchanges ?? [])].some((row) => !row.canceled_at)) {
    blockers.push("After-sales work or dispute evidence requires resolution and an approved retention treatment")
  }
  if (snapshot.inventory_reservations?.length) blockers.push("Stock reservations require resolution and an approved retention treatment")
  // A recorded refund proves an accounting movement, not external payout settlement or the end
  // of a dispute. Keep evidence and callbacks intact until the approved treatment exists.
  if (snapshot.payments?.some((row) => row.refunds?.length) || snapshot.staff_flags?.some((row) => !row.resolved_at)) blockers.push("Refund settlement and unresolved staff work require approved dispute and retention review")
  if (snapshot.loyalty_holds?.some((row) => row.status === "active") || snapshot.loyalty_earnings?.some((row) => row.status === "pending")) blockers.push("Open rewards movements must be resolved before anonymisation")
  if (snapshot.crypto_states?.some((row) => !["completed", "closed", "expired", "idle"].includes(row.status))) blockers.push("Crypto payment work must be resolved before anonymisation")
  if (snapshot.cashapp_payments?.some((row) => !["captured", "canceled"].includes(row.status))) blockers.push("Cash App payment work must be resolved before anonymisation")
  // Status and the programme switch cannot resolve future reward entitlement or refund movements.
  // Preserve the existing reward money and behaviour; refuse the erasure transition pending DR11.
  if (snapshot.loyalty_earnings?.length) blockers.push("Reward entitlement after erasure requires an owner decision and verified treatment")
  if (snapshot.plugin_review?.length || [...(snapshot.payments ?? []), ...(snapshot.payment_sessions ?? [])].some((row) => /octopay|octocart/i.test(row.provider_id ?? ""))) blockers.push("Local payment-plugin records require supported inventory, writer and retention treatment before erasure")
  if (snapshot.account_holders?.length) blockers.push("Saved provider accounts require a separate provider deletion and retention decision")
  if (snapshot.promotion_usage?.length) blockers.push("Personal promotion usage counters require an approved retention treatment without resetting redemption limits")
  if (snapshot.promotion_targets?.length) blockers.push("Personal promotion eligibility requires an approved retention or redaction treatment")
  if (["pricing_rules", "pricing_list_rules", "pricing_preferences"].some((section) => snapshot[section]?.length)) blockers.push("Personal pricing eligibility requires an approved retention treatment without broadening eligibility")
  const ownAffiliates = new Set(ids(snapshot.affiliates))
  // Do not tombstone the payee before its liabilities have a supported payable record. The
  // retained financial mutation exception deliberately grants no new payout or personal text.
  if (snapshot.affiliate_referrals?.some((row) => ownAffiliates.has(row.affiliate_id) && !["paid", "reversed", "rejected"].includes(row.status))) blockers.push("Unsettled affiliate liabilities require payout before anonymisation")
  if (snapshot.affiliate_payouts?.some((row) => typeof row.method === "string" ? !!row.method.trim() : meaningful(row.method))) blockers.push("Retained affiliate payout method text requires an approved redaction treatment")
  if (snapshot.affiliate_payouts?.some((row) => !ownAffiliates.has(row.affiliate_id) && (meaningful(row.note) || meaningful(row.reference)))) blockers.push("Another affiliate's linked payout text requires a retention or redaction treatment")
  for (const [section, label] of [["loyalty_ledger", "loyalty"], ["affiliate_ledger", "affiliate"]]) {
    if (snapshot[section]?.some((row) => (row.reason && !safeLedgerReasons.has(row.reason)) || !isFinancialLedgerMetadata(row.metadata) || meaningful(row.legacy_ref))) blockers.push(`Immutable ${label} ledger contains content requiring a retention or redaction decision`)
  }
  if (snapshot.inventory_movements?.some((row) => meaningful(row.note))) blockers.push("Immutable stock history contains a note requiring counsel review")
  if (snapshot.cashapp_events?.some((row) => meaningful(row.details) || (row.actor_type === "customer" && meaningful(row.actor_id)))) blockers.push("Immutable payment history contains content requiring counsel review")
  if (snapshot.order_change_actions?.some((row) => meaningful(row.details) || meaningful(row.internal_note))) blockers.push("Order change history requires a retention or redaction decision")
  if ([...(snapshot.order_transactions ?? []), ...(snapshot.order_credit_lines ?? []), ...(snapshot.cart_credit_lines ?? [])].some((row) => meaningful(row.reference) || meaningful(row.reference_id))) blockers.push("Financial transaction references require an approved retention policy")
  if (snapshot.payments?.some((row) => meaningful(row.data)) || snapshot.payment_sessions?.some((row) => meaningful(row.data))) blockers.push("Provider payment payloads require an approved field retention policy")
  if (snapshot.payment_sessions?.some((row) => meaningful(row.context) || meaningful(row.metadata))) blockers.push("Provider session context and metadata require an approved retention treatment")
  if (snapshot.crypto_states?.some((row) => meaningful(row.last_error) || meaningful(row.orphan))) blockers.push("Crypto diagnostics require a retention or redaction decision")
  if (snapshot.fulfillments?.some((row) => meaningful(row.data) || row.labels?.length)) blockers.push("Carrier payloads and shipping labels require a separate provider retention decision")
  if (snapshot.claims?.some((row) => [...(row.claim_items ?? []), ...(row.additional_items ?? [])].some((item: Row) => item.images?.length))) blockers.push("Claim image attachments require a separate file redaction and retention decision")
  return blockers
}

const ADDRESS_PATCH = Object.fromEntries(["company", "first_name", "last_name", "address_1", "address_2", "city", "country_code", "province", "postal_code", "phone", "metadata"].map((field) => [field, null]))

async function scrubItem(service: any, module: "order" | "cart", item: Row) {
  await service[module === "order" ? "updateOrderLineItems" : "updateLineItems"](item.id, { metadata: null })
  for (const tax of item.tax_lines ?? []) await service[module === "order" ? "updateOrderLineItemTaxLines" : "updateLineItemTaxLines"]({ id: tax.id, metadata: null })
  for (const adjustment of item.adjustments ?? []) await service[module === "order" ? "updateOrderLineItemAdjustments" : "updateLineItemAdjustments"]({ id: adjustment.id, description: null, ...(module === "cart" ? { metadata: null } : {}) })
}
async function scrubShipping(service: any, module: "order" | "cart", method: Row) {
  const patch = { id: method.id, metadata: null, data: null, ...(module === "order" ? { description: null } : {}) }
  if (module === "order") await service.updateOrderShippingMethods(patch)
  else await service.updateShippingMethods([patch])
  for (const tax of method.tax_lines ?? []) await service[module === "order" ? "updateOrderShippingMethodTaxLines" : "updateShippingMethodTaxLines"]({ id: tax.id, metadata: null })
  for (const adjustment of method.adjustments ?? []) await service[module === "order" ? "updateOrderShippingMethodAdjustments" : "updateShippingMethodAdjustments"]({ id: adjustment.id, description: null, ...(module === "cart" ? { metadata: null } : {}) })
}

// An irreversible operation has no compensation restoring personal data. Each mutation is idempotent. Suppression
// and independent record/import tombstones are written first. A durable id-only manifest allows every
// subtree to be re-inventoried even after a parent lookup link has been scrubbed. Financial totals, dates, rows and ledger foreign keys never change.
export async function performDeletion(scope: Scope, snapshot: Snapshot, reference: string): Promise<void> {
  return allowErasureWrites(() => performDeletionUnlocked(scope, snapshot, reference))
}
async function performDeletionUnlocked(scope: Scope, snapshot: Snapshot, reference: string): Promise<void> {
  if (deletionBlockers(snapshot).length) throw new DataRequestError("Deletion blocked; review the dry-run blockers")
  const customer = snapshot.customer[0]
  const lifecycle = scope.resolve("emailLifecycle")
  const upsertMarker = async (email: string, source: string, replace = false) => {
    const existing = await allRows(scope, "emailLifecycle", "EmailSuppressions", { email })
    if (!existing.length) await lifecycle.createEmailSuppressions({ email, reason: "manual", source })
    else if (replace) await lifecycle.updateEmailSuppressions({ id: existing[0].id, reason: "manual", source })
  }
  // Commit the complete recovery manifest before any link or personal field is removed.
  const manifest = Object.fromEntries(Object.entries(snapshot).filter(([section]) => !["staff_audit", "email_suppressions", "account_holder_links"].includes(section)).map(([section, rows]) => [section, ids(rows)]))
  const recoveryKey = recordKey(customer.id, "recovery")
  await upsertMarker(recoveryKey, JSON.stringify(manifest), true)
  await upsertMarker(recordKey(customer.id), `data-request:${customer.id}`)
  const recordIds = new Set<string>()
  const collectIds = (rows: Row[]) => {
    for (const row of rows) if (typeof row?.id === "string") recordIds.add(row.id)
  }
  // Root inventory rows and declared ORM relationships are authoritative. An arbitrary metadata/data
  // object containing { id: anotherCustomer } must never create that other customer's tombstone.
  for (const rows of Object.values(snapshot)) collectIds(rows)
  for (const source of SOURCES) {
    for (const relation of source.relations ?? []) {
      let rows = snapshot[source.section] ?? []
      for (const field of relation.split(".")) rows = rows.flatMap((row) => Array.isArray(row[field]) ? row[field] : row[field] && typeof row[field] === "object" ? [row[field]] : [])
      collectIds(rows)
    }
  }
  for (const id of recordIds) await upsertMarker(recordKey(id), "data-request-record")
  for (const key of reporterKeys(customer.id)) await upsertMarker(recordKey(key), "data-request-record")
  for (const identity of snapshot.auth_identities ?? []) {
    for (const provider of identity.provider_identities ?? []) {
      if (typeof provider.provider === "string" && typeof provider.entity_id === "string") await upsertMarker(recordKey(`${provider.provider}:${provider.entity_id}`, "auth-provider"), "data-request-auth")
    }
  }
  // The loyalty import marker is server-owned; buyer-editable metadata never proves import ownership.
  for (const account of snapshot.loyalty_accounts ?? []) if (account.legacy_user_id) await upsertMarker(recordKey(account.legacy_user_id, "legacy-user"), "data-request-import")
  for (const order of snapshot.orders ?? []) if (isLegacyOrder(order as never) && order.metadata?.legacy_user_id) await upsertMarker(recordKey(order.metadata.legacy_user_id, "legacy-user"), "data-request-import")
  for (const order of snapshot.orders ?? []) {
    if (isLegacyOrder(order as never) && order.metadata?.legacy_order_id) await upsertMarker(recordKey(order.metadata.legacy_order_id, "legacy-order"), "data-request-import")
  }
  const emails = [...new Set([...subjectEmails(snapshot), customer.email, ...(snapshot.orders ?? []).map((row) => row.email), ...(snapshot.carts ?? []).map((row) => row.email), ...(snapshot.email_preferences ?? []).map((row) => row.email), ...((snapshot.affiliates ?? []).length ? [`${reference}@example.com`] : [])].filter((email): email is string => typeof email === "string" && !!email.trim()).map((email) => email.trim().toLowerCase()))]
  // At least one tombstone survives even when retrying a customer whose address has already been scrubbed.
  const hashes = emails.length ? emails.map(suppressionHash) : [suppressionHash(`${reference}@example.com`)]
  for (const hash of hashes) {
    await upsertMarker(hash, "data-request-email")
  }
  for (const row of snapshot.email_suppressions ?? []) {
    if (!String(row.email).startsWith("sha256:")) await lifecycle.deleteEmailSuppressions(row.id)
  }
  const auth = scope.resolve("auth")
  for (const identity of snapshot.auth_identities ?? []) {
    if (identity.provider_identities?.length) await auth.deleteProviderIdentities(ids(identity.provider_identities))
    await auth.deleteAuthIdentities([identity.id])
  }
  // Raw addresses and their network location: delete the ipinfo cache rows of the subject's visitors and events that
  // nothing else carries, BEFORE those rows are deleted, under the ipinfo fetch lock so no lookup starts for them
  // afterwards (lib/visitor-tracking/ip-info.ts). If anything later fails, the surviving rows let the retry's fresh
  // snapshot find the keys again; nothing depends on keys held only in memory.
  const ipKeys = ipKeysOfRows([...(snapshot.visitor_events ?? []), ...(snapshot.visitors ?? [])])
  if (ipKeys.length) await purgeErasedIpInfo(scope.resolve(ContainerRegistrationKeys.PG_CONNECTION), ipKeys, { visitorIds: ids(snapshot.visitors), eventIds: ids(snapshot.visitor_events) })
  // Children before parents. Hard deletes remove personal data, rather than only setting deleted_at.
  for (const section of ["visitor_events", "visitors", "testimonials", "review_reports", "reviews", "email_preferences", "abandoned_carts", "stock_alerts", "affiliate_attributions", "staff_notes", "staff_flags", "customer_group_memberships", "customer_addresses"]) {
    const source = SOURCES.find((entry) => entry.section === section)!
    const targets = ids(snapshot[section])
    if (targets.length) await scope.resolve(source.module)[`delete${source.entity}`](targets)
  }
  if (ids(snapshot.notifications).length) await scope.resolve("notification").deleteNotifications(ids(snapshot.notifications))
  for (const row of snapshot.order_addresses ?? []) await scope.resolve("order").updateOrderAddresses({ id: row.id, ...ADDRESS_PATCH, customer_id: null })
  for (const section of ["orders", "carts"]) {
    const module = section === "orders" ? "order" : "cart"
    const service = scope.resolve(module)
    for (const row of snapshot[section] ?? []) {
      if (module === "cart") {
        for (const address of [row.shipping_address, row.billing_address].filter(Boolean)) await service.updateAddresses({ id: address.id, ...ADDRESS_PATCH })
      }
      for (const item of row.items ?? []) await scrubItem(service, module, item)
      for (const method of row.shipping_methods ?? []) await scrubShipping(service, module, method)
      await service[module === "order" ? "updateOrders" : "updateCarts"](row.id, { email: null, customer_id: null, metadata: null, ...(module === "order" ? { no_notification: true } : {}) })
    }
  }
  for (const row of snapshot.order_item_versions ?? []) {
    await scope.resolve("order").updateOrderItems({ id: row.id, metadata: null })
    if (row.item) await scrubItem(scope.resolve("order"), "order", row.item)
  }
  for (const row of snapshot.order_shipping_versions ?? []) if (row.shipping_method) await scrubShipping(scope.resolve("order"), "order", row.shipping_method)
  for (const row of snapshot.cart_credit_lines ?? []) await scope.resolve("cart").updateCreditLines({ id: row.id, metadata: null })
  for (const row of snapshot.order_credit_lines ?? []) await scope.resolve("order").updateOrderCreditLines({ id: row.id, metadata: null })
  for (const row of snapshot.loyalty_accounts ?? []) await scope.resolve("loyalty").updateLoyaltyAccounts({ id: row.id, customer_id: reference, legacy_user_id: null, metadata: null })
  for (const section of ["loyalty_earnings", "loyalty_holds"]) {
    const source = SOURCES.find((entry) => entry.section === section)!
    for (const row of snapshot[section] ?? []) await scope.resolve("loyalty")[`update${source.entity}`]({ id: row.id, customer_id: reference })
  }
  for (const row of snapshot.affiliates ?? []) await scope.resolve("affiliate").updateAffiliates({ id: row.id, name: "Deleted customer", email: `${reference}@example.com`, customer_id: null, status: "paused", payout_details: null, payout_method: null, notes: null, applicant_message: null, applicant_website: null })
  for (const row of snapshot.affiliate_codes ?? []) {
    const code = `deleted-${createHash("sha256").update(row.id).digest("hex").slice(0, 24)}`
    await scope.resolve("affiliate").updateAffiliateCodes({ id: row.id, active: false, code, code_key: code, promotion_code: null })
  }
  for (const row of snapshot.affiliate_payouts ?? []) await scope.resolve("affiliate").updateAffiliatePayouts({ id: row.id, reference: null, note: null })
  const ownAffiliates = new Set(ids(snapshot.affiliates))
  for (const row of snapshot.affiliate_referrals ?? []) await scope.resolve("affiliate").updateAffiliateReferrals({ id: row.id, reason: null, ...(ownAffiliates.has(row.affiliate_id) ? { code_key: reference } : {}) })
  for (const row of snapshot.cashapp_payments ?? []) await scope.resolve("cashAppLedger").updateCashAppPayments({ id: row.id, customer_id: null, customer_reported_name: null, buyer_email_digest: null, client_ip_digest: null, staff_note: null, cancel_reason: null })
  for (const row of snapshot.fulfillments ?? []) {
    const service = scope.resolve("fulfillment")
    if (row.delivery_address) await service.updateFulfillmentAddresses({ id: row.delivery_address.id, ...ADDRESS_PATCH })
    await service.updateFulfillments({ id: row.id, metadata: null })
  }
  for (const [section, entity] of [["returns", "Returns"], ["claims", "OrderClaims"], ["exchanges", "OrderExchanges"], ["order_changes", "OrderChanges"]]) {
    for (const row of snapshot[section] ?? []) {
      await scope.resolve("order")[`update${entity}`]({ id: row.id, metadata: null, ...(section === "order_changes" ? { internal_note: null, description: null, declined_reason: null } : {}) })
      for (const item of row.items ?? []) if (section === "returns") await scope.resolve("order").updateReturnItems({ id: item.id, metadata: null, note: null })
      for (const item of [...(row.claim_items ?? []), ...(section === "claims" ? row.additional_items ?? [] : [])]) await scope.resolve("order").updateOrderClaimItems({ id: item.id, metadata: null, note: null })
      if (section === "exchanges") for (const item of row.additional_items ?? []) await scope.resolve("order").updateOrderExchangeItems({ id: item.id, metadata: null, note: null })
    }
  }
  for (const row of snapshot.payment_collections ?? []) await scope.resolve("payment").updatePaymentCollections(row.id, { metadata: null })
  for (const row of snapshot.payments ?? []) {
    await scope.resolve("payment").updatePayment({ id: row.id, metadata: null })
    for (const entry of row.captures ?? []) await scope.resolve("payment").updateCaptures({ id: entry.id, metadata: null })
    for (const entry of row.refunds ?? []) await scope.resolve("payment").updateRefunds({ id: entry.id, metadata: null, note: null })
  }
  for (const row of snapshot.payment_sessions ?? []) await scope.resolve("payment").updatePaymentSessions({ id: row.id, metadata: null, context: null })
  await scope.resolve("customer").updateCustomers(customer.id, { email: null, first_name: null, last_name: null, phone: null, company_name: null, metadata: null, has_account: false })
  const recovery = await allRows(scope, "emailLifecycle", "EmailSuppressions", { email: recoveryKey })
  if (recovery.length) await lifecycle.deleteEmailSuppressions(ids(recovery))
}
