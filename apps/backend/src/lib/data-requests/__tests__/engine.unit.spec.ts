import OrderModuleService from "@medusajs/order/dist/services/order-module-service"
import { Order, Return, OrderClaim, OrderExchange } from "@medusajs/order/dist/models"
import { allRows, deletionBlockers, loadSnapshot, performDeletion, requestSettings } from "../engine"

function fakeScope() {
  const calls: Array<{ module: string; method: string; args: any[] }> = []
  const rows: Record<string, Record<string, any[]>> = {
    customer: { Customers: [{ id: "cus_example", email: "requester@example.com", has_account: true }], CustomerAddresses: [{ id: "addr_example", customer_id: "cus_example" }] },
    order: { Orders: [{ id: "order_example", customer_id: "cus_example", status: "completed", email: "requester@example.com", total: 42, created_at: "2026-01-01" }] },
    cart: { Carts: [{ id: "cart_example", customer_id: "cus_example", email: "requester@example.com" }] },
    loyalty: { LoyaltyAccounts: [{ id: "loy_example", customer_id: "cus_example", store_credit_cents: 100 }], LoyaltyLedgerEntries: [{ id: "entry_example", account_id: "loy_example", reason: "earned", delta_credit_cents: 100 }] },
    visitorTracking: { Visitors: [{ id: "vis_example", customer_id: "cus_example" }], VisitorEvents: [{ id: "event_example", visitor_id: "vis_example" }] },
    auth: { AuthIdentities: [{ id: "auth_example", app_metadata: { customer_id: "cus_example" }, provider_identities: [{ id: "prov_example", provider: "emailpass" }] }] },
  }
  const scope = {
    resolve: (module: string) => module === "query" ? { graph: async () => ({ data: [] }) } : new Proxy({}, { get: (_, method: string) => async (...args: any[]) => {
      calls.push({ module, method, args })
      if (method.startsWith("listAndCount")) {
        const entries = rows[module]?.[method.slice(12)] ?? []
        return [args[1]?.skip ? [] : entries, entries.length]
      }
      return { id: "audit_example" }
    } }),
  }
  return { scope, calls, rows }
}

describe("data request engine", () => {
  it.each(Object.entries({ Orders: Order, Returns: Return, OrderClaims: OrderClaim, OrderExchanges: OrderExchange }))("reviews every installed %s scalar column and foreign key", async (entity, model) => {
    let selected: string[] = []
    const scope = { resolve: () => ({ [`listAndCount${entity}`]: async (_filter: any, config: any) => { selected = config.select; return [[], 0] } }) }
    await allRows(scope, "order", entity, {})
    const expected = Object.entries(model.parse().schema).flatMap(([field, property]) => {
      const definition = (property as any).parse()
      return definition.dataType ? [field] : ["belongsTo", "hasOneWithFK"].includes(definition.type) ? [`${field}_id`] : []
    })
    expect(selected.filter((field) => field !== "total").sort()).toEqual(expected.sort())
  })

  it.each(["Orders", "Returns", "OrderClaims", "OrderExchanges"])("keeps %s scalar fields through totals and pagination relation selection", async (entity) => {
    const order = { id: "order_guest", email: "requester@example.com", customer_id: null, order_id: "order_one", status: "completed", custom_display_id: "42", metadata: { legacy_order_id: "legacy_guest", legacy_order_number: 42 }, total: 42 }
    const totals = OrderModuleService.prototype as any
    const listAndCountOrders = async (_filter: any, config: any) => {
      // Use the installed totals helper. Paginated repository relation selection then needs explicit
      // root columns, even if the input select was undefined, or only ids and children are returned.
      totals.shouldIncludeTotals.call(totals, config)
      const stored = Object.fromEntries(Object.entries(order).filter(([field]) => config.select?.includes(field)))
      return [[{ id: order.id, ...stored, total: order.total }], 1]
    }
    const scope = { resolve: () => ({ [`listAndCount${entity}`]: listAndCountOrders }) }
    const rows = await allRows(scope, "order", entity, { id: order.id })
    expect(rows[0]).toMatchObject(entity === "Orders" ? { id: order.id, email: order.email, customer_id: null, status: order.status, custom_display_id: order.custom_display_id, metadata: order.metadata, total: 42 } : { id: order.id, order_id: order.order_id, metadata: order.metadata, total: 42 })
  })

  it("keeps export and deletion off until the owner confirms policy", () => {
    expect(requestSettings({})).toMatchObject({ export_enabled: false, deletion_enabled: false })
    expect(requestSettings({ DATA_REQUEST_EXPORT_ENABLED: "true" }).deletion_enabled).toBe(false)
  })

  it("loads every page, keeps module failures closed, and never silently returns a partial export", async () => {
    const { scope, calls } = fakeScope()
    const snapshot = await loadSnapshot(scope, { customer_id: "cus_example" })
    expect(snapshot.visitor_events).toHaveLength(1)
    expect(snapshot.loyalty_ledger).toHaveLength(1)
    expect(calls.some((c) => c.method === "listAndCountAuthIdentities")).toBe(true)
    await expect(loadSnapshot({ resolve: () => { throw new Error("requester@example.com") } }, { customer_id: "cus_example" })).rejects.toThrow("Data inventory unavailable")
  })

  it("refuses open orders, payment work and immutable free text before any write", () => {
    expect(deletionBlockers({ orders: [{ id: "order_example", status: "pending" }], crypto_states: [{ id: "state_example", status: "confirming" }] })).toContain("Open orders must be resolved before anonymisation")
    expect(deletionBlockers({ loyalty_ledger: [{ reason: "contact requester@example.com", metadata: { address: "private" } }] })).toContain("Immutable loyalty ledger contains content requiring a retention or redaction decision")
    expect(deletionBlockers({ affiliate_ledger: [{ reason: "A private note" }] })).toContain("Immutable affiliate ledger contains content requiring a retention or redaction decision")
    expect(deletionBlockers({ loyalty_ledger: [{ reason: "earned", metadata: null }], orders: [{ status: "completed" }] })).toEqual([])
    expect(deletionBlockers({ order_transactions: [{ reference: "requester@example.com" }] })).toContain("Financial transaction references require an approved retention policy")
    expect(deletionBlockers({ customer: [{ email: "requester@example.com" }], affiliates: [{ email: "alias@example.com" }] })).toContain("Associated email aliases require identity review before suppression")
  })

  it("scrubs identities and tracking, preserves financial values and never mutates an append-only ledger", async () => {
    const { scope, calls } = fakeScope()
    const snapshot = await loadSnapshot(scope, { customer_id: "cus_example" })
    await performDeletion(scope, snapshot, "anon_example")
    expect(calls.some((c) => c.method === "deleteVisitorEvents")).toBe(true)
    expect(calls.some((c) => c.method === "deleteProviderIdentities")).toBe(true)
    expect(calls.some((c) => c.method === "deleteAuthIdentities")).toBe(true)
    expect(calls.some((c) => /^(delete|update|softDelete).*(LedgerEntr|CashAppPaymentEvent|StaffAudit)/.test(c.method))).toBe(false)
    const order = calls.find((c) => c.method === "updateOrders")!
    expect(order.args[0]).toBe("order_example")
    expect(order.args[1]).toMatchObject({ email: null, metadata: null, customer_id: null })
    expect(order.args[1]).not.toHaveProperty("total")
    expect(order.args[1]).not.toHaveProperty("created_at")
    expect(calls.find((c) => c.method === "updateLoyaltyAccounts")!.args[0]).toMatchObject({ customer_id: "anon_example", metadata: null, legacy_user_id: null })
    const last = calls.filter((call) => /^(create|update|delete)/.test(call.method)).at(-1)!
    expect(last.method).toBe("updateCustomers")
    expect(last.args[1]).toMatchObject({ email: null, has_account: false, first_name: null })
  })

  it("does not start deletion when immutable content is present", async () => {
    const { scope, calls } = fakeScope()
    await expect(performDeletion(scope, { customer: [{ id: "cus_example" }], affiliate_ledger: [{ reason: "private" }] }, "anon_example")).rejects.toThrow("Deletion blocked")
    expect(calls).toEqual([])
  })

  it("uses the installed public Medusa signatures and clears replacement item notes", async () => {
    const { scope, calls } = fakeScope()
    const snapshot = {
      customer: [{ id: "cus_example", email: "requester@example.com" }],
      orders: [{ id: "order_example", status: "completed", items: [{ id: "ordli_example", metadata: { message: "private" } }] }],
      carts: [{ id: "cart_example", items: [{ id: "cali_example" }], shipping_methods: [{ id: "casm_example" }] }],
      claims: [{ id: "claim_example", canceled_at: "2026-01-01", additional_items: [{ id: "claitem_example", note: "private", metadata: {} }] }],
      exchanges: [{ id: "exchange_example", canceled_at: "2026-01-01", additional_items: [{ id: "oexcitem_example", note: "private", metadata: {} }] }],
      order_item_versions: [{ id: "orditem_example", metadata: { message: "private" }, item: { id: "ordli_old", metadata: { message: "private" } } }],
      order_credit_lines: [{ id: "credit_example", metadata: { message: "private" } }],
    }
    await performDeletion(scope, snapshot, "anon_example")
    expect(calls.find((call) => call.method === "updateOrderLineItems")!.args).toEqual(["ordli_example", { metadata: null }])
    expect(calls.find((call) => call.method === "updateLineItems")!.args).toEqual(["cali_example", { metadata: null }])
    expect(calls.find((call) => call.module === "cart" && call.method === "updateShippingMethods")!.args).toEqual([[{ id: "casm_example", metadata: null, data: null }]])
    expect(calls.find((call) => call.method === "updateOrderClaimItems")!.args[0]).toMatchObject({ id: "claitem_example", note: null, metadata: null })
    expect(calls.find((call) => call.method === "updateOrderExchangeItems")!.args[0]).toMatchObject({ id: "oexcitem_example", note: null, metadata: null })
    expect(calls.find((call) => call.method === "updateOrderItems")!.args[0]).toMatchObject({ id: "orditem_example", metadata: null })
    expect(calls.some((call) => call.method === "updateOrderLineItems" && call.args[0] === "ordli_old")).toBe(true)
    expect(calls.find((call) => call.method === "updateOrderCreditLines")!.args[0]).toMatchObject({ id: "credit_example", metadata: null })
  })
})

it("R1/R3: retained ledger metadata permits only typed financial bookkeeping", () => {
  expect(deletionBlockers({ loyalty_ledger: [{ reason: "earned", metadata: { order_id: "order_one", order_display_id: "42", earned_cents: 100, target_cents: 100, step: 1, amount_cents: 100 } }] })).toEqual([])
  for (const metadata of [{ order_id: "private@example.com" }, { order_display_id: "Private staff text" }, { amount_cents: "Private staff text" }, { unknown_text: "Private staff text" }]) {
    expect(deletionBlockers({ loyalty_ledger: [{ reason: "earned", metadata }] })).toContain("Immutable loyalty ledger contains content requiring a retention or redaction decision")
  }
})


it("CCPA5: an environment switch cannot enable erasure before local plugin and reward treatment", () => {
  expect(requestSettings({ DATA_REQUEST_DELETE_ENABLED: "true" }).deletion_enabled).toBe(false)
})

describe("guest twins (finding 5)", () => {
  // Filter-aware fake: guest checkout gives a has_account=false twin with the same address, and the guest order and cart carry its id.
  function twinScope() {
    const customers = [
      { id: "cus_account", email: "Requester@example.com", has_account: true },
      { id: "cus_twin", email: "requester@example.com", has_account: false },
      { id: "cus_other_twin", email: "other@example.com", has_account: false },
    ]
    const orders = [
      { id: "order_new", customer_id: "cus_account", email: "requester@example.com" },
      { id: "order_guest", customer_id: "cus_twin", email: "requester@example.com" },
      { id: "order_other", customer_id: "cus_other_twin", email: "other@example.com" },
    ]
    const carts = [{ id: "cart_guest", customer_id: "cus_twin", email: "requester@example.com" }]
    const matches = (row: any, filters: any) => Object.entries(filters ?? {}).every(([k, v]: [string, any]) =>
      v && typeof v === "object" && "$ilike" in v ? String(row[k] ?? "").toLowerCase() === String(v.$ilike).toLowerCase().replace(/\\/g, "")
        : Array.isArray(v) ? v.includes(row[k]) : row[k] === v)
    const table: Record<string, any[]> = { Customers: customers, Orders: orders, Carts: carts }
    const scope = {
      resolve: (module: string) => module === "query" ? { graph: async () => ({ data: [] }) } : new Proxy({}, { get: (_, method: string) => async (filters: any) => {
        if (!method.startsWith("listAndCount")) return { id: "audit_example" }
        const entries = (table[method.slice(12)] ?? []).filter((row) => matches(row, filters))
        return [entries, entries.length]
      } }),
    }
    return scope
  }
  it("inventories the guest twin's orders and carts alongside the account, by id or by email", async () => {
    for (const selector of [{ customer_id: "cus_account" }, { email: "requester@example.com" }]) {
      const snapshot = await loadSnapshot(twinScope(), selector)
      expect(snapshot.customer.map((row: any) => row.id)).toEqual(["cus_account"])
      expect(snapshot.orders.map((row: any) => row.id)).toEqual(["order_guest", "order_new"])
      expect(snapshot.carts.map((row: any) => row.id)).toEqual(["cart_guest"])
    }
  })
  it("never includes another address's twin and keeps erasure hard-locked off", async () => {
    const snapshot = await loadSnapshot(twinScope(), { customer_id: "cus_account" })
    expect(snapshot.orders.map((row: any) => row.id)).not.toContain("order_other")
    expect(requestSettings({ DATA_REQUEST_DELETE_ENABLED: "true" }).deletion_enabled).toBe(false)
  })
})
