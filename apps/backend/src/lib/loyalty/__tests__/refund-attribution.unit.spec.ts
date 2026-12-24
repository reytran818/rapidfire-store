import { reconcileOrderRewards } from "../earning"
import { FakeLoyaltyService, makeOrder, makeScope } from "./fakes"

const now = new Date("2026-10-11T12:00:00Z")

describe("independent return and refund reconciliation", () => {
  it.each(["pending", "available", "spent"].flatMap((state) => [0, 40].flatMap((credit) => [0, 1000, 2500].map((overlap) => [state, credit, overlap] as const))))("reconciles %s credit with %i store credit and %i attributed overlap", async (state, credit, overlap) => {
    const service = new FakeLoyaltyService()
    service.settings.hold_days = state === "pending" ? 7 : 0
    const order = makeOrder({ items: 100, credit, shipping: 12.99 })
    order.tax_total = 10
    order.total = 122.99 - credit
    order.payment_collections[0].captured_amount = order.total
    order.items = [{ id: "item_a", unit_price: 25, is_tax_inclusive: false, tax_lines: [{ rate: 10 }], adjustments: [], detail: { quantity: 4, return_received_quantity: 0 } }]
    order.returns = [{ id: "return_1", canceled_at: null, items: [{ id: "return_a", item_id: "item_a", quantity: 1, received_quantity: 0, damaged_quantity: 0 }] }]
    const { scope } = makeScope(service, { order_1: order })
    const run = (at = now) => reconcileOrderRewards(scope as never, order.id, at)
    await run()
    expect(service.earnings[0].status).toBe(state === "pending" ? "pending" : "available")
    const earned = credit ? 120 : 200
    if (state === "spent") await service.adjust({ account_id: service.accounts[0].id, delta_credit_cents: -earned, reason: "redeemed" })
    order.items[0].detail.return_received_quantity = 1
    order.returns[0].items[0].received_quantity = 1
    await run()
    order.payment_collections[0].refunded_amount = 25
    order.payment_collections[0].payments[0].refunds = [{ id: "refund_b", amount: 25, metadata: { rewards_allocation: {
      items_cents: 2500, shipping_cents: 0, tax_cents: 0,
      return_links: overlap ? [{ return_item_id: "return_a", amount_cents: overlap }] : [],
    } } }]
    await run()
    const expected = Math.round(earned * (5000 + overlap) / 10000)
    expect(service.earnings[0].target_cents).toBe(expected)
    await run(new Date("2026-10-20T12:00:00Z"))
    const snapshot = JSON.stringify(service.ledger)
    await run(new Date("2026-10-20T12:00:00Z"))
    expect(JSON.stringify(service.ledger)).toBe(snapshot)
    expect(service.accounts[0]).toMatchObject({ store_credit_cents: state === "spent" ? 0 : expected, clawback_cents: state === "spent" ? earned - expected : 0 })
    const earnedEntries = service.ledger.filter((entry) => entry.idempotency_key?.startsWith("earn:"))
    expect(earnedEntries.reduce((sum, entry) => sum + entry.delta_credit_cents - entry.delta_clawback_cents, 0)).toBe(expected)
  })
})
