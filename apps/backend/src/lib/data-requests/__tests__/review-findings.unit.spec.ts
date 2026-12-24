import { createHash } from "node:crypto"
import { deletionBlockers, loadSnapshot, performDeletion } from "../engine"
import { bundleCsv, exportBundle, reporterKeys } from "../privacy"
import { assertIngestionAllowed, recordKey } from "../erasure-state"
import { blockErasedCustomer } from "../routes"

// Stateful module doubles exercise rediscovery after failure, not just the sequence of calls.
function database() {
  const tables: Record<string, any[]> = {
    Customers: [{ id: "cus_one", email: "requester@example.com" }, { id: "cus_two", email: " REQUESTER@EXAMPLE.COM " }],
    Orders: [{ id: "order_one", customer_id: "cus_one", email: "requester@example.com", status: "completed" }],
    Carts: [{ id: "cart_one", customer_id: "cus_one", email: "requester@example.com" }],
    Affiliates: [{ id: "aff_one", customer_id: null, email: "REQUESTER@example.com", name: "Applicant", applicant_message: "Application" }],
    AffiliatePayouts: [{ id: "payout_one", affiliate_id: "aff_one", note: "Private payout", reference: "Private reference" }],
    PaymentCollections: [{ id: "pc_one" }],
    Payments: [{ id: "pay_one", payment_collection_id: "pc_one", metadata: { private: "Payment personal data" } }],
    Fulfillments: [],
    Reviews: [{ id: "review_one", customer_id: "cus_one" }],
    ReviewReports: [{ id: "report_other", review_id: "review_one", reporter_key: "c:another", reason: "Other reporter", created_at: "2026-01-01" }, { id: "report_one", review_id: "review_elsewhere", reporter_key: `c:${createHash("sha256").update("rf-review-report:customer:cus_one").digest("hex").slice(0, 32)}`, reason: "My report" }],
    EmailSuppressions: [],
  }
  const calls: string[] = []
  let fail = ""
  function matches(row: any, filters: any): boolean {
    return Object.entries(filters).every(([key, wanted]: [string, any]) => {
      if (key === "$or") return wanted.some((f: any) => matches(row, f))
      if (wanted?.$ilike) return String(row[key] ?? "").trim().toLowerCase() === wanted.$ilike.replace(/\\(.)/g, "$1")
      if (Array.isArray(wanted)) return wanted.includes(row[key])
      if (wanted && typeof wanted === "object") return matches(row[key] ?? {}, wanted)
      return wanted === null ? row[key] == null : row[key] === wanted
    })
  }
  const scope = { resolve: (module: string): any => module === "query" ? { graph: async ({ entity, filters }: any) => ({ data: (tables[entity === "order" ? "Orders" : "Carts"] ?? []).filter((r) => filters.id.includes(r.id)).map((r) => entity === "order" ? { id: r.id, cart: { id: "cart_one" }, payment_collections: [{ id: "pc_one" }], fulfillments: [{ id: "ful_one" }] } : { id: r.id, payment_collection: { id: "pc_one" } }) }) } : new Proxy({}, { get: (_, method: string) => async (...args: any[]) => {
    if (method === fail) { fail = ""; throw new Error("Injected service failure") }
    const list = method.match(/^list(AndCount)?(.+)$/)
    if (list) {
      const rows = (tables[list[2]] ?? []).filter((r) => matches(r, args[0]))
      return list[1] ? [rows.slice(args[1]?.skip ?? 0, (args[1]?.skip ?? 0) + (args[1]?.take ?? rows.length)), rows.length] : rows
    }
    calls.push(method)
    const mutate = method.match(/^(create|update|delete)(.+)$/)!
    const entity = mutate[2] === "Payment" ? "Payments" : mutate[2]
    tables[entity] ??= []
    if (mutate[1] === "create") { const row = { id: `${entity}_${tables[entity].length}`, ...args[0] }; tables[entity].push(row); return row }
    if (mutate[1] === "delete") { const ids = Array.isArray(args[0]) ? args[0] : [args[0]]; tables[entity] = tables[entity].filter((r) => !ids.includes(r.id)); return }
    const patch = typeof args[0] === "string" ? { id: args[0], ...args[1] } : args[0]
    Object.assign(tables[entity].find((r) => r.id === patch.id) ?? {}, patch)
  } }) }
  return { tables, scope, calls, failAt: (method: string) => { fail = method } }
}

describe("CCPA8 payment account-holder disclosure ownership", () => {
  function holderScope(db: ReturnType<typeof database>, linkedCustomers: any[] = []) {
    const query = db.scope.resolve("query")
    return { resolve: (key: string): any => key === "query" ? { graph: async (input: any) => {
      if (input.entity !== "customer") return query.graph(input)
      expect(input.filters).toEqual({ id: ["cus_one"] })
      expect(input.fields).toEqual(["id", "account_holders.id"])
      expect(input.withDeleted).toBe(true)
      return { data: linkedCustomers }
    } } : db.scope.resolve(key) }
  }

  it.each(["foreign account", "unlinked email", "ambiguous email", "recovery manifest", "foreign graph root"])("defers %s candidates without disclosing any holder identifiers", async (scenario) => {
    const db = database()
    const holder: Record<string, any> = { id: "holder_private", email: "REQUESTER@example.com", external_id: "provider_private", created_at: "2026-01-01", customer_id: "cus_two", metadata: { customer_id: "cus_one" } }
    db.tables.AccountHolders = scenario === "ambiguous email" ? [holder, { ...holder, id: "holder_unlinked", customer_id: null }] : [holder]
    if (scenario === "unlinked email") delete holder.customer_id
    if (scenario === "recovery manifest") {
      holder.email = "old@example.com"
      db.tables.EmailSuppressions = [{ id: "recovery_one", email: recordKey("cus_one", "recovery"), source: JSON.stringify({ account_holders: [holder.id], account_holder_links: [holder.id] }) }]
    }
    const roots = scenario === "foreign graph root" ? [{ id: "cus_two", account_holders: [{ id: holder.id }] }] : []
    const snapshot = await loadSnapshot(holderScope(db, roots), { customer_id: "cus_one" })
    expect(snapshot.account_holder_links).toEqual([])
    expect(snapshot.account_holders).toHaveLength(db.tables.AccountHolders.length)
    expect(deletionBlockers(snapshot)).toContain("Saved provider accounts require a separate provider deletion and retention decision")
    const bundle = exportBundle(snapshot)
    expect(bundle.data.account_holders).toEqual([])
    for (const output of [JSON.stringify(bundle), bundleCsv(bundle)]) {
      expect(output).not.toContain(holder.id)
      expect(output).not.toContain(holder.external_id)
      expect(output).not.toContain("holder_unlinked")
    }
    expect(bundle.exclusions).toContain("Payment account holders without an independently verified customer link await identity review")
  })

  it.each(["REQUESTER@example.com", "old@example.com"])("exports independently linked holders with %s while excluding same-email candidates", async (email) => {
    const db = database()
    db.tables.AccountHolders = [
      { id: "holder_owned", email, external_id: "provider_owned", created_at: "2026-01-01" },
      { id: "holder_foreign", email: "requester@example.com", external_id: "provider_foreign" },
    ]
    const snapshot = await loadSnapshot(holderScope(db, [{ id: "cus_one", account_holders: [{ id: "holder_owned" }] }]), { customer_id: "cus_one" })
    expect(snapshot.account_holders).toHaveLength(2)
    const bundle = exportBundle(snapshot)
    expect(bundle.data.account_holders).toEqual([db.tables.AccountHolders[0]])
    expect(JSON.stringify(bundle)).not.toContain("holder_foreign")
    expect(bundleCsv(bundle)).not.toContain("provider_foreign")
    expect(bundle.data.account_holder_links).toBeUndefined()
  })

  it("fails closed for snapshots without verified link evidence, including holder-owned-looking fields", () => {
    const snapshot = { customer: [{ id: "cus_one", email: "requester@example.com" }], account_holders: [{ id: "holder_unproven", email: "requester@example.com", customer_id: "cus_one", external_id: "provider_unproven" }] }
    expect(exportBundle(snapshot).data.account_holders).toEqual([])
    expect(exportBundle({ ...snapshot, account_holder_links: [{ id: "holder_unproven", customer_id: "cus_two" }] }).data.account_holders).toEqual([])
  })
})

describe("CCPA7 notification disclosure ownership", () => {
  const customerTemplates = [
    ["order-confirmation", "order"], ["order-cancelled", "order"],
    ["payment-received", "order"], ["order-shipped", "order"],
    ["order-delivered", "order"], ["order-refunded", "order"],
    ["cashapp-payment-reminder", "order"], ["abandoned-cart-1", "cart"],
    ["abandoned-cart-2", "cart"], ["welcome", "customer"],
    ["marketing-confirm", "email_preference"],
  ]

  it.each([
    ["staff-new-order", "order"], ["staff-alert-digest", "order"],
    ["staff-action-required", "crypto_payment"], ["staff-buying-brief", "forecast_brief"],
    ["staff-low-stock-digest", "low_stock_digest"], ["password-reset", "user"],
    ["future-template", "order"],
  ])("excludes the complete %s staff or unreviewed record even for an owned resource", async (template, resourceType) => {
    const db = database()
    db.tables.Notifications = [{ id: "notification_private", to: "requester@example.com", template, resource_type: resourceType, resource_id: "order_one", created_at: "2026-01-01" }]
    const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
    expect(snapshot.notifications).toHaveLength(1)
    const bundle = exportBundle(snapshot)
    expect(bundle.data.notifications).toEqual([])
    expect(bundleCsv(bundle)).not.toContain("notification_private")
  })

  it.each(customerTemplates)("%s requires independent %s ownership, not a same-address recipient", async (template, resourceType) => {
    const db = database()
    db.tables.Orders = [{ id: "order_foreign", customer_id: "cus_two", email: "requester@example.com" }]
    db.tables.Carts = [{ id: "cart_foreign", customer_id: "cus_two", email: "requester@example.com" }]
    db.tables.Notifications = [{ id: "notification_foreign", to: "REQUESTER@example.com", template, resource_type: resourceType, resource_id: `${resourceType}_foreign` }]
    const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
    expect(snapshot.orders).toEqual([])
    expect(snapshot.carts).toEqual([])
    expect(snapshot.notifications).toHaveLength(1)
    const bundle = exportBundle(snapshot)
    expect(bundle.data.notifications).toEqual([])
    expect(bundleCsv(bundle)).not.toContain("notification_foreign")
  })

  it.each(customerTemplates)("exports %s only with a verified owned %s reference", (template, resourceType) => {
    const resourceId = resourceType === "customer" ? "cus_one" : `${resourceType}_one`
    const notification = { id: "notification_owned", to: " REQUESTER@EXAMPLE.COM ", template, resource_type: resourceType, resource_id: resourceId, status: "success", created_at: "2026-01-01", data: { subject: "Private payload" } }
    const snapshot = {
      customer: [{ id: "cus_one", email: "requester@example.com" }],
      orders: [{ id: "order_one", customer_id: "cus_one" }],
      carts: [{ id: "cart_one", customer_id: "cus_one" }],
      email_preferences: [{ id: "email_preference_one", customer_id: "cus_one" }],
      notifications: [notification],
    }
    const bundle = exportBundle(snapshot)
    expect(bundle.data.notifications).toEqual([expect.objectContaining({ id: notification.id, template, resource_type: resourceType, resource_id: resourceId })])
    expect(bundleCsv(bundle)).toContain(resourceId)
    expect(JSON.stringify(bundle)).not.toContain("Private payload")
    for (const patch of [{ resource_type: "unreviewed" }, { resource_id: null }, { resource_id: "" }, { resource_type: "customer", resource_id: "cus_one" }, { to: "alias@example.com" }]) {
      if (patch.resource_type === resourceType) continue
      expect(exportBundle({ ...snapshot, notifications: [{ ...notification, ...patch }] }).data.notifications).toEqual([])
    }
  })

  it.each(["order", "cart", "email_preference"])("verifies unattached %s email and rejects foreign account rows already in inventory", (resourceType) => {
    const section = { order: "orders", cart: "carts", email_preference: "email_preferences" }[resourceType]!
    const template = { order: "order-confirmation", cart: "abandoned-cart-1", email_preference: "marketing-confirm" }[resourceType]!
    for (const owner of [
      { customer_id: "cus_two", email: "requester@example.com" },
      { customer_id: null, email: "other@example.com" },
      { customer_id: null },
    ]) {
      const snapshot = { customer: [{ id: "cus_one", email: "requester@example.com" }], [section]: [{ id: "resource_one", ...owner }], notifications: [{ id: "notification_one", to: "requester@example.com", template, resource_type: resourceType, resource_id: "resource_one" }] }
      expect(exportBundle(snapshot).data.notifications).toEqual([])
      snapshot[section] = [{ id: "resource_one", customer_id: null, email: " REQUESTER@EXAMPLE.COM " }]
      expect(exportBundle(snapshot).data.notifications).toHaveLength(1)
    }
  })
})

describe("review findings", () => {
  it("F1: a second erasure with the same case-folded email cannot admit the first JWT", async () => {
    const db = database()
    for (const id of ["cus_one", "cus_two"]) await performDeletion(db.scope, { customer: db.tables.Customers.filter((r) => r.id === id) }, `anon_${id}`)
    for (const id of ["cus_one", "cus_two"]) {
      const next = jest.fn()
      await blockErasedCustomer({ scope: db.scope, auth_context: { actor_type: "customer", actor_id: id } } as never, {} as never, next)
      expect(next.mock.calls[0][0]?.message).toBe("This customer account has been removed")
    }
  })

  it("F2: deletion inventories other reporters but export discloses only the requester's reports", async () => {
    const db = database()
    const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
    expect(snapshot.review_reports.map((r) => r.id)).toContain("report_other")
    const exported = exportBundle(snapshot).data.review_reports
    expect(exported.map((r) => r.id)).toEqual(["report_one"])
    expect(JSON.stringify(exported)).not.toContain("c:another")
  })

  it("F3: staff free text and future columns are absent from every explicit export section", () => {
    const data = exportBundle({
      customer: [{ id: "cus_one", email: "requester@example.com", new_private_column: "Hidden" }],
      cashapp_payments: [{ id: "cash_one", amount_cents: 100, cancel_reason: "Hidden", captured_by: "Hidden" }],
      affiliate_referrals: [{ id: "ref_one", commission_amount: 1, reason: "Hidden" }],
      affiliate_ledger: [{ id: "entry_one", amount: 1, reason: "Hidden" }],
      orders: [{ id: "order_one", total: 1, metadata: { arbitrary: "Hidden" }, items: [{ id: "item_one", title: "Item", new_private_column: "Hidden", adjustments: [{ id: "adj_one", amount: 1, description: "Hidden" }] }] }],
      testimonials: [{ id: "test_one", source_review_id: "review_one", quote: "Hidden", author_name: "Hidden" }],
      unknown_section: [{ id: "unknown", text: "Hidden" }],
    }).data
    expect(JSON.stringify(data)).not.toContain("Hidden")
    expect(data.cashapp_payments[0].amount_cents).toBe(100)
    expect(data.affiliate_ledger[0].amount).toBe(1)
  })

  it.each(["updatePayment", "updateAffiliatePayouts", "updateCustomers"])("F4: a retry rediscovers and finishes all subtrees after %s fails", async (method) => {
    const db = database()
    // This linked affiliate is included even before the exact-email inventory fix.
    db.tables.Affiliates[0].customer_id = "cus_one"
    const first = await loadSnapshot(db.scope, { customer_id: "cus_one" })
    db.failAt(method)
    await expect(performDeletion(db.scope, first, "anon_" + "a".repeat(32))).rejects.toThrow("Injected")
    const retry = await loadSnapshot(db.scope, { customer_id: "cus_one" })
    await performDeletion(db.scope, retry, "anon_" + "a".repeat(32))
    expect(db.tables.Payments[0].metadata).toBeNull()
    expect(db.tables.AffiliatePayouts[0].note).toBeNull()
    expect(db.tables.Customers[0].email).toBeNull()
    expect(db.tables.EmailSuppressions.some((row) => row.email === recordKey("cus_one", "recovery"))).toBe(false)
  })

  it("F6: exact verified email includes unlinked applications and their children for export and erasure", async () => {
    const db = database()
    const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
    expect(snapshot.affiliates.map((r) => r.id)).toEqual(["aff_one"])
    expect(snapshot.affiliate_payouts.map((r) => r.id)).toEqual(["payout_one"])
    expect(exportBundle(snapshot).data.affiliates[0].applicant_message).toBe("Application")
    await performDeletion(db.scope, snapshot, "anon_" + "a".repeat(32))
    expect(db.tables.Affiliates[0].applicant_message).toBeNull()
    expect(db.tables.AffiliatePayouts[0].reference).toBeNull()
  })

  it("F6: retained application-ledger text blocks completion before any mutation", async () => {
    const db = database()
    db.tables.AffiliateLedgerEntries = [{ id: "entry_one", affiliate_id: "aff_one", reason: "Private retention reason" }]
    const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
    await expect(performDeletion(db.scope, snapshot, "anon_" + "a".repeat(32))).rejects.toThrow("Deletion blocked")
    expect(db.calls).toEqual([])
  })

  it("F6: an exact-email application attached to another account requires identity review", async () => {
    const db = database()
    db.tables.Affiliates[0].customer_id = "cus_two"
    await expect(loadSnapshot(db.scope, { customer_id: "cus_one" })).rejects.toThrow("identity review")
  })
})


describe("second review relationship and retention classes", () => {
  it.each(["order", "cart"])("R3: inventories buyer-side referrals and immutable reasons through %s links", async (link) => {
    const db = database()
    db.tables.Affiliates = []
    db.tables.AffiliateReferrals = [{ id: "ref_buyer", affiliate_id: "aff_other", [link + "_id"]: link + "_one", reason: "Private withholding reason", code_key: "OTHER" }]
    db.tables.AffiliateLedgerEntries = [{ id: "entry_buyer", affiliate_id: "aff_other", referral_id: "ref_buyer", reason: "Withheld by staff: private text" }]
    const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
    expect(snapshot.affiliate_referrals.map((row) => row.id)).toEqual(["ref_buyer"])
    expect(snapshot.affiliate_ledger.map((row) => row.id)).toEqual(["entry_buyer"])
    await expect(performDeletion(db.scope, snapshot, "anon_" + "a".repeat(32))).rejects.toThrow("Deletion blocked")
    expect(db.calls).toEqual([])
    db.tables.AffiliateLedgerEntries[0].reason = "refund"
    await performDeletion(db.scope, await loadSnapshot(db.scope, { customer_id: "cus_one" }), "anon_" + "a".repeat(32))
    expect(db.tables.AffiliateReferrals[0]).toMatchObject({ reason: null, code_key: "OTHER", affiliate_id: "aff_other" })
    expect(db.tables.AffiliateLedgerEntries[0].reason).toBe("refund")
  })

  it("R2: affiliate exports mask other buyers but the buyer receives only their own links", () => {
    const referral = { id: "ref_one", affiliate_id: "aff_one", cart_id: "cart_buyer", order_id: "order_buyer", order_display_id: "987654", commission_amount: 10, status: "approved", currency_code: "usd" }
    const earning = exportBundle({ customer: [{ id: "cus_affiliate" }], affiliates: [{ id: "aff_one", customer_id: "cus_affiliate" }], orders: [], carts: [], affiliate_referrals: [referral] }).data.affiliate_referrals[0]
    expect(earning.commission_amount).toBe(10)
    expect(earning.order_number).not.toBe("987654")
    for (const key of ["cart_id", "order_id", "order_display_id"]) expect(earning).not.toHaveProperty(key)
    const buyer = exportBundle({ customer: [{ id: "cus_buyer" }], affiliates: [], orders: [{ id: "order_buyer", customer_id: "cus_buyer" }], carts: [{ id: "cart_buyer", customer_id: "cus_buyer" }], affiliate_referrals: [referral], affiliate_ledger: [{ id: "entry_other", affiliate_id: "aff_other", referral_id: "ref_one", payout_id: "payout_other", amount: 10 }] }).data
    // Finding 7: the buyer keeps only existence, date and a masked order number, never another party's commission figures.
    expect(Object.keys(buyer.affiliate_referrals[0]).sort()).toEqual(["id", "order_number"])
    expect(buyer.affiliate_referrals[0].order_number).not.toBe("987654")
    for (const key of ["commission_amount", "rate_percent", "basis_amount", "paid_out_amount", "status", "order_id", "cart_id", "order_display_id", "affiliate_id", "code_id", "code_key", "payout_id"]) expect(buyer.affiliate_referrals[0]).not.toHaveProperty(key)
    const dated = exportBundle({ customer: [{ id: "cus_buyer" }], affiliates: [], orders: [], carts: [], affiliate_referrals: [{ ...referral, ordered_at: "2026-01-02", rate_percent: 10, basis_amount: 100, paid_out_amount: 10 }] }).data.affiliate_referrals[0]
    expect(dated.ordered_at).toBe("2026-01-02")
    expect(dated).not.toHaveProperty("rate_percent")
    expect(buyer.affiliate_ledger[0]).not.toHaveProperty("affiliate_id")
    expect(buyer.affiliate_ledger[0]).not.toHaveProperty("payout_id")
  })

  it.each(["completed", "archived", "canceled"])("R6: delivery retention blocks %s orders regardless of age before any erasure", async (status) => {
    const db = database()
    const snapshot = { customer: [db.tables.Customers[0]], orders: [{ id: "order_one", status, created_at: "2000-01-01", shipping_address: { id: "address_one", address_1: "Synthetic delivery address" } }] }
    expect(deletionBlockers(snapshot)).toContain("Delivery receipts and addresses require an approved enforceable retention or archive policy")
    await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
    expect(db.calls).toEqual([])
  })

  it.each(["order_addresses", "fulfillments"])("R6: detached or recovered %s cannot bypass delivery retention", async (section) => {
    const db = database()
    await expect(performDeletion(db.scope, { customer: [db.tables.Customers[0]], [section]: [{ id: "record_one" }] }, "anon_example")).rejects.toThrow("Deletion blocked")
    expect(db.calls).toEqual([])
  })

  it("R5: guest import erasure keeps a legacy-order digest after clearing metadata", async () => {
    const db = database()
    db.tables.Orders[0] = { ...db.tables.Orders[0], customer_id: null, custom_display_id: "42", metadata: { legacy_order_id: "legacy_guest", legacy_order_number: 42, legacy_user_id: null } }
    await performDeletion(db.scope, { customer: [db.tables.Customers[0]], orders: [db.tables.Orders[0]] }, "anon_example")
    expect(db.tables.Orders[0].metadata).toBeNull()
    expect(db.tables.EmailSuppressions.some((row) => row.email === recordKey("legacy_guest", "legacy-order"))).toBe(true)
    expect(JSON.stringify(db.tables.EmailSuppressions)).not.toContain("legacy_guest")
  })
})


it("R2: affiliate attribution inventory never exports another buyer's cart bearer", () => {
  const data = exportBundle({ customer: [{ id: "cus_aff" }], affiliates: [{ id: "aff_one" }], affiliate_codes: [{ id: "code_one", affiliate_id: "aff_one" }], orders: [], carts: [], affiliate_attributions: [{ id: "attr_other", cart_id: "cart_other", code_id: "code_one", code_key: "OWN" }] }).data
  expect(data.affiliate_attributions).toEqual([])
  expect(JSON.stringify(data)).not.toContain("cart_other")
})

it("R2: buyer attribution exports exclude another affiliate's internal record links", () => {
  const data = exportBundle({ customer: [{ id: "cus_buyer" }], affiliates: [], affiliate_codes: [], carts: [{ id: "cart_own", customer_id: "cus_buyer" }], affiliate_attributions: [{ id: "attr_own", cart_id: "cart_own", code_id: "code_other", code_key: "OTHER", source: "link" }] }).data
  expect(data.affiliate_attributions[0]).toMatchObject({ cart_id: "cart_own", source: "link" })
  expect(data.affiliate_attributions[0]).not.toHaveProperty("code_id")
  expect(data.affiliate_attributions[0]).not.toHaveProperty("code_key")
})

it("R6: completed cart addresses cannot bypass retention when a receipt relation is missing", async () => {
  const db = database()
  await expect(performDeletion(db.scope, { customer: [db.tables.Customers[0]], carts: [{ id: "cart_one", completed_at: "2026-01-01", shipping_address: { id: "address_one" } }] }, "anon_example")).rejects.toThrow("Deletion blocked")
  expect(db.calls).toEqual([])
})


it("R4: erasing a reporter removes their reports without erasing another review or banning another reporter", async () => {
  const db = database()
  db.tables.Reviews.push({ id: "review_elsewhere", customer_id: "cus_other" })
  const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
  await performDeletion(db.scope, snapshot, "anon_example")
  expect(db.tables.ReviewReports).toEqual([])
  expect(db.tables.Reviews.map((row) => row.id)).toEqual(["review_elsewhere"])
  for (const key of reporterKeys("cus_one")) await expect(assertIngestionAllowed(db.scope, { review_id: "review_elsewhere", reporter_key: key })).rejects.toThrow("removed")
  await expect(assertIngestionAllowed(db.scope, { review_id: "review_elsewhere", reporter_key: "c:another" })).resolves.toBeUndefined()
})


it.each([0, " 42 "])("R5: verified legacy order number %s retains its durable source marker", async (number) => {
  const db = database()
  const order = { id: "legacy_order", status: "completed", custom_display_id: number, metadata: { legacy_order_id: "legacy_source", legacy_order_number: String(number).trim() } }
  await performDeletion(db.scope, { customer: [db.tables.Customers[0]], orders: [order] }, "anon_example")
  expect(db.tables.EmailSuppressions.some((row) => row.email === recordKey("legacy_source", "legacy-order"))).toBe(true)
})

it("R4: erasure retains provider-subject digests before removing linked identities", async () => {
  const db = database()
  const identity = { id: "auth_one", provider_identities: [{ id: "provider_one", provider: "google", entity_id: "subject_one", user_metadata: { email: "requester@example.com" } }] }
  await performDeletion(db.scope, { customer: [db.tables.Customers[0]], auth_identities: [identity] }, "anon_example")
  expect(db.tables.EmailSuppressions.some((row) => row.email === recordKey("google:subject_one", "auth-provider"))).toBe(true)
  expect(JSON.stringify(db.tables.EmailSuppressions)).not.toContain("subject_one")
})

it("inventories and erases customer group membership metadata without deleting the shared group", async () => {
  const db = database()
  db.tables.CustomerGroupCustomers = [{ id: "membership_one", customer_id: "cus_one", customer_group_id: "group_one", metadata: { private_note: "Sample private membership" } }]
  db.tables.CustomerGroups = [{ id: "group_one", name: "Sample group" }]
  const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
  expect(snapshot.customer_group_memberships).toHaveLength(1)
  const view = exportBundle(snapshot).data.customer_group_memberships[0]
  expect(view).toMatchObject({ customer_id: "cus_one", customer_group_id: "group_one" })
  expect(view).not.toHaveProperty("metadata")
  await performDeletion(db.scope, snapshot, "anon_example")
  expect(db.tables.CustomerGroupCustomers).toEqual([])
  expect(db.tables.CustomerGroups).toHaveLength(1)
})

it.each(["cus_one", "REQUESTER@example.com"])("inventories personal promotion counters by id or exact email and blocks erasure without resetting usage", async (value) => {
  const db = database()
  db.tables.CampaignBudgetUsages = [{ id: "usage_one", attribute_value: value, used: 3, budget_id: "budget_one" }, { id: "usage_other", attribute_value: "other@example.com", used: 1 }]
  const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
  expect(snapshot.promotion_usage.map((row) => row.id)).toEqual(["usage_one"])
  expect(exportBundle(snapshot).data.promotion_usage[0]).toMatchObject({ attribute_value: value, used: 3 })
  await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
  expect(db.calls).toEqual([])
  expect(db.tables.CampaignBudgetUsages[0].used).toBe(3)
})

it.each(["cus_one", "REQUESTER@example.com"])("inventories personal promotion eligibility values without exporting another target", async (value) => {
  const db = database()
  db.tables.PromotionRuleValues = [{ id: "target_one", value, promotion_rule_id: "rule_one" }, { id: "target_other", value: "other@example.com", promotion_rule_id: "rule_one" }]
  const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
  expect(snapshot.promotion_targets.map((row) => row.id)).toEqual(["target_one"])
  expect(exportBundle(snapshot).data.promotion_targets).toHaveLength(1)
  await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
  expect(db.calls).toEqual([])
})

it("R3: a buyer's linked affiliate payout text blocks erasure while its unrelated financial totals stay private", async () => {
  const db = database()
  db.tables.Affiliates = []
  db.tables.AffiliateReferrals = [{ id: "ref_buyer", affiliate_id: "aff_other", order_id: "order_one", payout_id: "payout_other", reason: null }]
  db.tables.AffiliatePayouts = [{ id: "payout_other", affiliate_id: "aff_other", amount: 200, note: "Sample buyer details", reference: "Sample transfer reference" }]
  const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
  expect(snapshot.affiliate_payouts.map((row) => row.id)).toEqual(["payout_other"])
  expect(exportBundle(snapshot).data.affiliate_payouts).toEqual([])
  await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
  expect(db.calls).toEqual([])
  expect(db.tables.AffiliatePayouts[0].reference).toBe("Sample transfer reference")
})

it("F1/R4: buyer-writable JSON cannot poison another account's record tombstone", async () => {
  const db = database()
  const snapshot = {
    customer: [{ ...db.tables.Customers[0], metadata: { id: "cus_other", nested: [{ id: "review_other" }] } }],
    carts: [{ id: "cart_one", metadata: { copied: { id: "auth_other" } }, items: [{ id: "item_one", metadata: { id: "order_other" }, tax_lines: [{ id: "tax_one" }] }] }],
    auth_identities: [{ id: "auth_one", provider_identities: [{ id: "provider_one", provider: "emailpass", entity_id: "requester@example.com", user_metadata: { id: "cus_other" } }] }],
  }
  await performDeletion(db.scope, snapshot, "anon_example")
  for (const id of ["cus_other", "review_other", "auth_other", "order_other"]) {
    expect(db.tables.EmailSuppressions.some((row) => row.email === recordKey(id))).toBe(false)
    await expect(assertIngestionAllowed(db.scope, { id })).resolves.toBeUndefined()
  }
  for (const id of ["cus_one", "cart_one", "item_one", "tax_one", "auth_one", "provider_one"]) expect(db.tables.EmailSuppressions.some((row) => row.email === recordKey(id))).toBe(true)
})


describe("third review", () => {
  it("T1: discloses only subject-owned purchases, with no shared browser history", async () => {
    const db = database()
    db.tables.Visitors = [{ id: "vis_one", customer_id: "cus_one", first_landing_path: "/private", fingerprint_id: "shared" }]
    db.tables.VisitorEvents = [
      { id: "event_other", visitor_id: "vis_one", type: "purchase", order_id: "order_other", value: 999 },
      { id: "event_history", visitor_id: "vis_one", type: "page_view", path: "/private" },
      { id: "event_own", visitor_id: "vis_unlinked", type: "purchase", order_id: "order_one", value: 42, currency_code: "usd", path: "/private", ip_hash: "shared" },
    ]
    const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
    expect(snapshot.visitor_events.map((row) => row.id)).toContain("event_own")
    const data = exportBundle(snapshot).data
    expect(data.visitor_events).toEqual([{ id: "event_own", type: "purchase", order_id: "order_one", value: 42, currency_code: "usd" }])
    expect(data.visitors).toEqual([])
    expect(JSON.stringify(data)).not.toContain("/private")
    expect(JSON.stringify(data)).not.toContain("order_other")
  })

  it.each(["pending", "approved"])("T3: affiliate %s liabilities block erasure before tombstones or scrubbing", async (status) => {
    const db = database()
    db.tables.AffiliateReferrals = [{ id: "ref_one", affiliate_id: "aff_one", status, commission_amount: 5 }]
    const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
    expect(deletionBlockers(snapshot)).toContain("Unsettled affiliate liabilities require payout before anonymisation")
    await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
    expect(db.calls).toEqual([])
  })

  it("T4: payout-method staff text is excluded and retained method text blocks either side", async () => {
    const db = database()
    db.tables.Affiliates[0].payout_method = "Hidden staff text"
    db.tables.AffiliatePayouts[0].method = "Hidden staff text concerning buyer@example.com"
    const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
    expect(JSON.stringify(exportBundle(snapshot))).not.toContain("Hidden staff text")
    expect(deletionBlockers(snapshot)).toContain("Retained affiliate payout method text requires an approved redaction treatment")
    await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
    expect(db.calls).toEqual([])
    expect(deletionBlockers({ affiliate_payouts: [{ id: "payout_other", affiliate_id: "aff_other", method: "buyer@example.com" }] })).toContain("Retained affiliate payout method text requires an approved redaction treatment")
  })

  it("T5: empty-metadata emailpass entity aliases require identity review before any erasure", async () => {
    const db = database()
    db.tables.AuthIdentities = [{ id: "auth_one", app_metadata: { customer_id: "cus_one" }, provider_identities: [{ id: "provider_one", provider: "emailpass", entity_id: "old@example.com", user_metadata: {} }] }]
    db.tables.Notifications = [{ id: "notification_old", to: "OLD@example.com" }]
    const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
    expect(snapshot.notifications.map((row) => row.id)).toContain("notification_old")
    expect(exportBundle(snapshot).data.notifications).toEqual([])
    expect(deletionBlockers(snapshot)).toContain("Associated email aliases require identity review before suppression")
    await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
    expect(db.calls).toEqual([])
  })

  it.each([
    ["order_changes", { id: "change_one", order_id: "order_one", status: "pending", internal_note: "dispute evidence" }],
    ["order_changes", { id: "change_one", order_id: "order_one", status: "requested" }],
    ["returns", { id: "return_one", order_id: "order_one", status: "partially_received" }],
    ["claims", { id: "claim_one", order_id: "order_one" }],
    ["exchanges", { id: "exchange_one", order_id: "order_one" }],
  ])("T6: %s work blocks erasure on a completed addressless order", async (section, row) => {
    const db = database()
    const snapshot = { customer: [db.tables.Customers[0]], orders: db.tables.Orders, [section as string]: [row] }
    expect(deletionBlockers(snapshot)).toContain("After-sales work or dispute evidence requires resolution and an approved retention treatment")
    await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
    expect(db.calls).toEqual([])
  })
})


it("inventories cart credit lines, order summaries and reservations instead of silently retaining their links", async () => {
  const db = database()
  db.tables.CreditLines = [{ id: "credit_one", cart_id: "cart_one", amount: 1, metadata: { private: "Hidden" } }]
  db.tables.OrderSummaries = [{ id: "summary_one", order_id: "order_one", totals: { total: 42 } }]
  db.tables.Orders[0].items = [{ id: "ordli_one" }]
  db.tables.ReservationItems = [{ id: "reservation_one", line_item_id: "ordli_one", metadata: { private: "Hidden" } }]
  const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
  expect(snapshot.cart_credit_lines.map((row) => row.id)).toEqual(["credit_one"])
  expect(snapshot.order_summaries.map((row) => row.id)).toEqual(["summary_one"])
  expect(snapshot.inventory_reservations.map((row) => row.id)).toEqual(["reservation_one"])
  expect(deletionBlockers(snapshot)).toContain("Stock reservations require resolution and an approved retention treatment")
  expect(JSON.stringify(exportBundle(snapshot))).not.toContain("Hidden")
  await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
  expect(db.calls).toEqual([])
})


it("inventories personal pricing rules without disclosing another eligible customer", async () => {
  const db = database()
  db.tables.PriceRules = [{ id: "price_rule_one", attribute: "customer_id", value: "cus_one" }]
  db.tables.PriceListRules = [{ id: "list_rule_one", attribute: "customer_id", value: ["cus_one", "cus_other"] }]
  db.tables.PricePreferences = [{ id: "preference_one", attribute: "email", value: "REQUESTER@example.com" }]
  const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
  expect(snapshot.pricing_rules.map((row) => row.id)).toEqual(["price_rule_one"])
  expect(snapshot.pricing_list_rules.map((row) => row.id)).toEqual(["list_rule_one"])
  expect(snapshot.pricing_preferences.map((row) => row.id)).toEqual(["preference_one"])
  expect(JSON.stringify(exportBundle(snapshot))).not.toContain("cus_other")
  expect(deletionBlockers(snapshot)).toContain("Personal pricing eligibility requires an approved retention treatment without broadening eligibility")
  await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
  expect(db.calls).toEqual([])
})


it("inventories customer-linked provider aliases and return-linked delivery records", async () => {
  const db = database()
  db.tables.Returns = [{ id: "return_one", order_id: "order_one", status: "canceled" }]
  db.tables.Fulfillments = [{ id: "ful_return", delivery_address: { id: "address_return" } }]
  db.tables.AccountHolders = [{ id: "holder_alias", email: "old@example.com" }]
  const query = db.scope.resolve("query")
  const scope = { resolve: (key: string): any => key === "query" ? { graph: async (input: any) => {
    expect(input.withDeleted).toBe(true)
    if (input.entity === "customer") return { data: [{ id: "cus_one", account_holders: [{ id: "holder_alias" }] }] }
    if (input.entity === "return") return { data: [{ id: "return_one", fulfillments: [{ id: "ful_return" }] }] }
    return query.graph(input)
  } } : db.scope.resolve(key) }
  const snapshot = await loadSnapshot(scope, { customer_id: "cus_one" })
  expect(snapshot.account_holders.map((row) => row.id)).toEqual(["holder_alias"])
  expect(snapshot.fulfillments.map((row) => row.id)).toEqual(["ful_return"])
  expect(deletionBlockers(snapshot)).toContain("Saved provider accounts require a separate provider deletion and retention decision")
  expect(deletionBlockers(snapshot)).toContain("Delivery receipts and addresses require an approved enforceable retention or archive policy")
  await expect(performDeletion(scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
  expect(db.calls).toEqual([])
})


it.each([
  { payments: [{ id: "payment_one", refunds: [{ id: "refund_one", amount: 5 }] }], staff_flags: [] },
  { staff_flags: [{ id: "flag_one", target_id: "order_one", flag: "review", resolved_at: null }], payments: [] },
])("blocks refund settlement or unresolved staff work independently of completed parent orders", async (work) => {
  const db = database()
  const snapshot = { customer: [db.tables.Customers[0]], orders: db.tables.Orders, ...work }
  expect(deletionBlockers(snapshot)).toContain("Refund settlement and unresolved staff work require approved dispute and retention review")
  await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
  expect(db.calls).toEqual([])
})


it.each(["context", "metadata"])("blocks retained provider session %s content before any erasure", async (field) => {
  const db = database()
  const snapshot = { customer: [db.tables.Customers[0]], payment_sessions: [{ id: "session_one", [field]: { personal: "private@example.com" } }] }
  expect(deletionBlockers(snapshot)).toContain("Provider session context and metadata require an approved retention treatment")
  await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
  expect(db.calls).toEqual([])
})


it("CCPA5: a guest reminder never discloses a different buyer's restored cart or purchase", () => {
  const snapshot = {
    customer: [{ id: "cus_one", email: "requester@example.com" }],
    carts: [{ id: "cart_original", customer_id: null, email: "requester@example.com" }],
    orders: [{ id: "order_other", customer_id: "cus_other", email: "other@example.com" }],
    abandoned_carts: [{ id: "reminder_one", cart_id: "cart_original", email: "requester@example.com", restored_cart_id: "cart_other", recovered_order_id: "order_other", recovered_value_cents: 12000, recovered_at: "2026-10-01", status: "recovered" }],
  }
  const view = exportBundle(snapshot).data.abandoned_carts[0]
  expect(view.cart_id).toBe("cart_original")
  for (const field of ["restored_cart_id", "recovered_order_id", "recovered_value_cents", "recovered_at", "status"]) expect(view).not.toHaveProperty(field)
})

it.each(["cart_id", "restored_cart_id"])("CCPA5: recovery %s needs independent cart ownership", (field) => {
  const data = exportBundle({ customer: [{ id: "cus_one" }], carts: [{ id: "cart_other", customer_id: "cus_other" }], abandoned_carts: [{ id: "reminder_one", [field]: "cart_other" }] }).data
  expect(data.abandoned_carts[0]).not.toHaveProperty(field)
})

it("CCPA5: independently owned recovery links remain exportable", () => {
  const view = exportBundle({ customer: [{ id: "cus_one" }], carts: [{ id: "cart_one", customer_id: "cus_one" }], orders: [{ id: "order_one", customer_id: "cus_one" }], abandoned_carts: [{ id: "reminder_one", restored_cart_id: "cart_one", recovered_order_id: "order_one", recovered_value_cents: 12000 }] }).data.abandoned_carts[0]
  expect(view).toMatchObject({ restored_cart_id: "cart_one", recovered_order_id: "order_one", recovered_value_cents: 12000 })
})

it.each(["pending", "available", "reversed", "unknown"])("CCPA5: %s rewards defer erasure without deciding entitlement", (status) => {
  const snapshot = { loyalty_earnings: [{ id: "earning_one", status, earned_cents: 1000, applied_cents: 0 }] }
  const before = JSON.stringify(snapshot)
  expect(deletionBlockers(snapshot)).toContain("Reward entitlement after erasure requires an owner decision and verified treatment")
  expect(JSON.stringify(snapshot)).toBe(before)
})

it("CCPA5: local plugin records defer erasure independently of payment status", () => {
  expect(deletionBlockers({ payments: [{ id: "pay_one", provider_id: "pp_octopay_native", captured_at: "2026-10-01" }] })).toContain("Local payment-plugin records require supported inventory, writer and retention treatment before erasure")
})


it("CCPA5: inventory does not adopt the shopper who used a guest reminder in another browser", async () => {
  const db = database()
  db.tables.Carts = [{ id: "cart_guest", customer_id: null, email: "requester@example.com" }, { id: "cart_other", customer_id: "cus_other", email: "other@example.com" }]
  db.tables.Orders = [{ id: "order_other", customer_id: "cus_other", email: "other@example.com", status: "completed" }]
  db.tables.AbandonedCarts = [{ id: "reminder_guest", cart_id: "cart_guest", customer_id: null, email: "requester@example.com", restored_cart_id: "cart_other", recovered_order_id: "order_other", recovered_value_cents: 10000 }]
  const snapshot = await loadSnapshot(db.scope, { customer_id: "cus_one" })
  expect(snapshot.orders).toEqual([])
  expect(snapshot.carts.map((row) => row.id)).toEqual(["cart_guest"])
  const bundle = exportBundle(snapshot)
  expect(bundle.data.abandoned_carts[0]).toMatchObject({ id: "reminder_guest", cart_id: "cart_guest" })
  expect(JSON.stringify(bundle.data)).not.toContain("cart_other")
  expect(JSON.stringify(bundle.data)).not.toContain("order_other")
  expect(bundle.data.abandoned_carts[0]).not.toHaveProperty("recovered_value_cents")
})

it("CCPA5: outstanding earning refusal precedes suppression, anonymisation and every financial write", async () => {
  const db = database()
  const snapshot = { customer: [db.tables.Customers[0]], loyalty_earnings: [{ id: "earning_one", customer_id: "cus_one", status: "available", earned_cents: 1000, applied_cents: 0 }] }
  const before = JSON.stringify(snapshot)
  await expect(performDeletion(db.scope, snapshot, "anon_example")).rejects.toThrow("Deletion blocked")
  expect(JSON.stringify(snapshot)).toBe(before)
  expect(db.calls).toEqual([])
  expect(db.tables.EmailSuppressions).toEqual([])
})
