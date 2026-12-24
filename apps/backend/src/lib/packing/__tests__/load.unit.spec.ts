import { isOrderPaid } from "../../../modules/cashapp-payment/lib/fulfillment-guard"
import { loadPackableOrders, PACKABLE_ORDERS_SQL } from "../load"

const row = (extra: Record<string, unknown>) => ({
  id: "order_1",
  display_id: 1,
  custom_display_id: null,
  created_at: "2026-10-01T00:00:00Z",
  units_to_pack: 2,
  total: 20,
  payments: [],
  provider_id: null,
  ...extra,
})
const dbReturning = (rows: Array<Record<string, unknown>>) => ({
  raw: async () => ({ rows }),
  transaction: async () => {
    throw new Error("unused")
  },
})
const pay = (extra: Record<string, unknown> = {}) => ({
  provider_id: "pp_cashapp_default",
  amount: 20,
  captured_at: null,
  canceled_at: null,
  ...extra,
})

describe("packing paid flag", () => {
  it("uses the fulfillment guard's captured-payment rule, not the collection status", async () => {
    const rows = [
      row({ id: "captured", payments: [pay({ captured_at: "2026-10-01T01:00:00Z" })] }),
      row({ id: "authorized", payments: [pay()] }),
      row({ id: "no_payment", payments: [] }),
      row({ id: "canceled_only", payments: [pay({ canceled_at: "2026-10-01T01:00:00Z" })] }),
      row({ id: "free", total: 0, payments: [] }),
    ]
    const paid = Object.fromEntries((await loadPackableOrders(dbReturning(rows), { limit: 500, offset: 0 })).orders.map((o) => [o.id, o.paid]))
    expect(paid).toEqual({ captured: true, authorized: false, no_payment: false, canceled_only: false, free: true })
  })

  it("agrees with isOrderPaid for the same input", async () => {
    const cases = [
      { total: 20, payments: [pay({ captured_at: "x" })] },
      { total: 20, payments: [pay()] },
      { total: 20, payments: [pay({ captured_at: "x" }), pay({ canceled_at: "y" })] },
      { total: 0, payments: [] },
      { total: null, payments: [] },
    ]
    for (const c of cases) {
      const [order] = (await loadPackableOrders(dbReturning([row(c)]), { limit: 500, offset: 0 })).orders
      expect(order.paid).toBe(isOrderPaid({ total: c.total, payment_collections: [{ payments: c.payments }] }))
    }
  })

  it("keeps the SQL free of the jsonb ? operator and reads live payments and the latest summary", () => {
    expect((PACKABLE_ORDERS_SQL.match(/\?/g) ?? []).length).toBe(2) // limit and offset
    expect(PACKABLE_ORDERS_SQL).toContain("captured_at")
    expect(PACKABLE_ORDERS_SQL).toContain("canceled_at")
    expect(PACKABLE_ORDERS_SQL).not.toContain("pc.status = 'completed'")
  })
})
