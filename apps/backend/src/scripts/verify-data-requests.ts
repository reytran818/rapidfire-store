import type { ExecArgs } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { randomBytes } from "node:crypto"
import { execFileSync } from "node:child_process"
import { chmodSync } from "node:fs"
import { join } from "node:path"
import { strict as assert } from "node:assert"
import { allRows, DataRequestError, deletionBlockers, loadSnapshot, performDeletion } from "../lib/data-requests/engine"
import { importRowIsErased } from "../lib/data-requests/erasure-state"
import { laneBackupEnv } from "../lib/data-requests/fixture-backup"
import { exportBundle } from "../lib/data-requests/privacy"
import { suppressionHash } from "../lib/email/suppression-hash"

// In-process behaviour check against this lane's catalog-only clone. No email, checkout, paid provider or
// external service is invoked. Refuses existing customer/order/cart/auth rows, then takes a private backup
// before creating any fixtures. All synthetic rows are removed by their saved ids.
export default async function verifyDataRequests({ container }: ExecArgs) {
  const config = container.resolve("configModule") as any
  const database = new URL(config.projectConfig.databaseUrl)
  if (database.pathname !== "/rl_data_requests_ccpa_3" || database.hostname !== "127.0.0.1" || database.port !== "5432") throw new Error("Refusing data request fixtures outside the lane database")
  if (process.env.EMAIL_PROVIDER !== "none") throw new Error("Runtime fixtures require email sending disabled")
  const customerService = container.resolve(Modules.CUSTOMER) as any
  const orderService = container.resolve(Modules.ORDER) as any
  const cartService = container.resolve(Modules.CART) as any
  const lifecycle = container.resolve("emailLifecycle") as any
  const loyalty = container.resolve("loyalty") as any
  const tracking = container.resolve("visitorTracking") as any
  const review = container.resolve("review") as any
  const auth = container.resolve(Modules.AUTH) as any
  const promotion = container.resolve(Modules.PROMOTION) as any
  const created: Record<string, string[]> = {}
  const save = (table: string, row: { id: string }) => { (created[table] ??= []).push(row.id); return row }
  for (const [module, entity] of [["customer", "Customers"], ["order", "Orders"], ["cart", "Carts"], ["auth", "AuthIdentities"], ["emailLifecycle", "EmailSuppressions"]]) {
    const [, count] = await container.resolve<any>(module)[`listAndCount${entity}`]({}, { take: 1, withDeleted: true })
    if (count) throw new Error(`Unexpected records in ${entity}; fixtures stopped without reading values`)
  }
  const out = process.env.LANE_OUT
  if (!out) throw new Error("Lane output directory required")
  const backup = join(out, "catalog-only-before-data-requests.dump")
  try {
    execFileSync("pg_dump", ["-Fc", "-f", backup], { env: { ...process.env, ...laneBackupEnv(config.projectConfig.databaseUrl) }, stdio: ["ignore", "ignore", "pipe"] })
    chmodSync(backup, 0o600)
  } catch {
    throw new Error("Lane database backup failed; no fixtures created")
  }
  const fixtureKey = randomBytes(8).toString("hex")
  const email = `data-request-${fixtureKey}@example.com`
  let passed = false
  let stage = "fixture creation"
  try {
    const customer = save("Customers", await customerService.createCustomers({ email, has_account: true, first_name: "Sample", metadata: { fixture: "data-requests" } }))
    const group = save("CustomerGroups", await customerService.createCustomerGroups({ name: "Sample fixture group" }))
    save("CustomerGroupCustomers", await customerService.addCustomerToGroup({ customer_id: customer.id, customer_group_id: group.id, metadata: { private_note: "Sample internal note" } }))
    const identity = save("AuthIdentities", await auth.createAuthIdentities({ app_metadata: { customer_id: customer.id, fixture: "data-requests" } }))
    save("ProviderIdentities", await auth.createProviderIdentities({ auth_identity_id: identity.id, provider: "emailpass", entity_id: email, user_metadata: { email } }))
    save("CustomerAddresses", await customerService.createCustomerAddresses({ customer_id: customer.id, first_name: "Sample", address_1: "Example", city: "Example", country_code: "us" }))
    const order = save("Orders", await orderService.createOrders({ customer_id: customer.id, email, currency_code: "usd", status: "completed", items: [{ title: "Sample item", unit_price: 42, quantity: 1 }] }))
    await orderService.updateOrders(order.id, { status: "completed" })
    const receipt = save("OrderAddresses", await orderService.createOrderAddresses({ customer_id: customer.id, first_name: "Sample", address_1: "Example", country_code: "us" }))
    const legacyId = `guest_${fixtureKey}`
    const guest = save("Orders", await orderService.createOrders({ email, currency_code: "usd", metadata: { legacy_order_id: legacyId, legacy_order_number: 42, legacy_user_id: null }, items: [] }))
    // The core generator replaces custom_display_id on create; match the real importer's follow-up update.
    await orderService.updateOrders(guest.id, { status: "completed", custom_display_id: "42" })
    const cart = save("Carts", await cartService.createCarts({ customer_id: customer.id, email, currency_code: "usd", metadata: { fixture: "data-requests" }, shipping_address: { first_name: "Sample", address_1: "Example", country_code: "us" } }))
    save("LoyaltyAccounts", await loyalty.createLoyaltyAccounts({ customer_id: customer.id, metadata: { legacy_internal: "Sample internal note" } }))
    save("EmailPreferences", await lifecycle.createEmailPreferences({ customer_id: customer.id, email, marketing: "none" }))
    save("AbandonedCarts", await lifecycle.createAbandonedCarts({ customer_id: customer.id, email, cart_id: cart.id }))
    const visitor = save("Visitors", await tracking.createVisitors({ id: `vis_${randomBytes(16).toString("hex")}`, customer_id: customer.id, first_seen_at: new Date(), last_seen_at: new Date() }))
    save("VisitorEvents", await tracking.createVisitorEvents({ id: `event_${fixtureKey}`, visitor_id: visitor.id, type: "page_view", occurred_at: new Date(), path: "/us" }))
    const entry = save("Reviews", await review.createReviews({ customer_id: customer.id, product_id: "prod_example", order_id: order.id, rating: 4, body: "Sample review", display_name: "Sample" }))
    save("Testimonials", await review.createTestimonials({ quote: "Sample review", author_name: "Sample", source_review_id: entry.id }))
    stage = "initial inventory"
    let snapshot = await loadSnapshot(container, { customer_id: customer.id })
    console.log(`DATA REQUEST inventory counts=${JSON.stringify(Object.fromEntries(Object.entries(snapshot).map(([section, rows]) => [section, rows.length])))}`)
    assert.equal(snapshot.orders.length, 2)
    assert.equal(snapshot.customer_group_memberships.length, 1)
    assert.equal(snapshot.carts.length, 1)
    assert.equal(snapshot.customer_addresses.length, 1)
    assert.equal(snapshot.visitor_events.length, 1)
    assert.equal(snapshot.email_preferences.length, 1)
    assert.equal(snapshot.reviews.length, 1)
    assert.equal(snapshot.auth_identities.length, 1)
    stage = "retention blocker"
    assert.ok(deletionBlockers(snapshot).some((blocker) => blocker.startsWith("Delivery receipts")))
    await assert.rejects(() => performDeletion(container, snapshot, `anon_${fixtureKey}`), /Deletion blocked/)
    assert.equal((await customerService.retrieveCustomer(customer.id)).email, email)
    // Remove only the synthetic retained-receipt fixture, then exercise an eligible address-free erasure.
    await orderService.deleteOrderAddresses([receipt.id])
    stage = "promotion usage retention"
    const campaign = save("Campaigns", await promotion.createCampaigns({ name: "Sample fixture campaign", campaign_identifier: `data-request-${fixtureKey}` }))
    const budget = save("CampaignBudgets", await promotion.createCampaignBudgets({ campaign_id: campaign.id, type: "use_by_attribute", attribute: "customer_email", limit: 1 }))
    const usage = save("CampaignBudgetUsages", await promotion.createCampaignBudgetUsages({ budget_id: budget.id, attribute_value: email.toUpperCase(), used: 1 }))
    snapshot = await loadSnapshot(container, { customer_id: customer.id })
    assert.equal(snapshot.promotion_usage.length, 1)
    assert.ok(deletionBlockers(snapshot).some((blocker) => blocker.startsWith("Personal promotion")))
    await assert.rejects(() => performDeletion(container, snapshot, `anon_${fixtureKey}`), /Deletion blocked/)
    assert.equal(Number((await promotion.retrieveCampaignBudgetUsage(usage.id)).used), 1)
    assert.equal(exportBundle(snapshot).data.promotion_usage.length, 1)
    // Remove only this synthetic counter so the address-free eligible fixture can exercise erasure.
    await promotion.deleteCampaignBudgetUsages([usage.id])
    snapshot = await loadSnapshot(container, { customer_id: customer.id })
    stage = "eligible export"
    const byEmail = await loadSnapshot(container, { email: email.toUpperCase() })
    assert.equal(byEmail.customer[0].id, customer.id)
    const bundle = exportBundle(snapshot)
    assert.equal(JSON.stringify(bundle).includes("Sample internal note"), false)
    const original = snapshot.orders.find((entry) => entry.id === order.id)!
    const originalTotal = original.total
    assert.equal(Number(originalTotal), 42)
    const originalDate = new Date(original.created_at).toISOString()
    stage = "eligible erasure"
    await performDeletion(container, snapshot, `anon_${fixtureKey}`)
    stage = "erasure assertions"
    const scrubbed = await customerService.retrieveCustomer(customer.id)
    assert.equal(scrubbed.email, null)
    assert.equal(scrubbed.first_name, null)
    assert.equal(scrubbed.metadata, null)
    const retained = await orderService.retrieveOrder(order.id, { select: ["id", "email", "customer_id", "metadata", "total", "created_at"] })
    assert.equal(retained.email, null)
    assert.equal(retained.customer_id, null)
    assert.equal(String(retained.total), String(originalTotal))
    assert.equal(new Date(retained.created_at).toISOString(), originalDate)
    assert.equal((await allRows(container, "visitorTracking", "VisitorEvents", { visitor_id: visitor.id })).length, 0)
    assert.equal((await allRows(container, "emailLifecycle", "EmailPreferences", { customer_id: customer.id })).length, 0)
    assert.equal((await allRows(container, "emailLifecycle", "EmailSuppressions", { email: suppressionHash(email) })).length, 1)
    assert.equal((await allRows(container, "auth", "AuthIdentities", { id: identity.id })).length, 0)
    assert.equal((await allRows(container, "customer", "CustomerGroupCustomers", { customer_id: customer.id })).length, 0)
    stage = "installed writer boundaries"
    await assert.rejects(() => review.createTestimonials({ source_review_id: entry.id, quote: "Sample quote", author_name: "Sample" }), /removed/)
    await assert.rejects(() => auth.getAuthIdentityProviderService("emailpass").create({ entity_id: email }), /removed/)
    stage = "guest import tombstone"
    assert.equal(await importRowIsErased(container, { _id: legacyId, userId: null, contactEmail: `corrected-${fixtureKey}@example.com` }, "order"), true)
    passed = true
  } catch (error) {
    if (error instanceof DataRequestError) throw new Error(error.message)
    throw new Error(`Data request runtime check failed at ${stage}; no fixture values logged`)
  } finally {
    for (const [service, entity] of [[review, "Testimonials"], [review, "Reviews"], [tracking, "VisitorEvents"], [tracking, "Visitors"], [lifecycle, "AbandonedCarts"], [lifecycle, "EmailPreferences"], [loyalty, "LoyaltyAccounts"], [cartService, "Carts"], [orderService, "Orders"], [orderService, "OrderAddresses"], [customerService, "CustomerAddresses"], [customerService, "CustomerGroupCustomers"], [customerService, "CustomerGroups"], [promotion, "CampaignBudgetUsages"], [promotion, "CampaignBudgets"], [promotion, "Campaigns"], [auth, "ProviderIdentities"], [auth, "AuthIdentities"], [customerService, "Customers"]] as Array<[any, string]>) {
      if (created[entity]?.length) await service[`delete${entity}`](created[entity])
    }
    const hashes = await allRows(container, "emailLifecycle", "EmailSuppressions", {})
    if (hashes.length) await lifecycle.deleteEmailSuppressions(hashes.map((row) => row.id))
    for (const [module, entity] of [["customer", "Customers"], ["order", "Orders"], ["order", "OrderAddresses"], ["cart", "Carts"], ["auth", "AuthIdentities"], ["emailLifecycle", "EmailSuppressions"]]) {
      const [, count] = await container.resolve<any>(module)[`listAndCount${entity}`]({}, { take: 1, withDeleted: true })
      assert.equal(count, 0, `${entity}: fixture cleanup incomplete`)
    }
    console.log(`DATA REQUEST RUNTIME ${passed ? "GREEN" : "RED"}; synthetic customer, order, cart and custom module rows removed`)
  }
}
