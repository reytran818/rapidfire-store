import { decorateCartTotals } from "@medusajs/framework/utils"
import { isOrderPaid } from "../lib/fulfillment-guard"

// PAID_CHECK_TOTAL_SQL reads order_summary.totals.original_order_total. Medusa's order module writes
// that figure at creation from decorateCartTotals(...).total, i.e. AFTER promotion adjustments and
// credit lines (calculateOrderChange: original_order_total = order.total). These tests run the
// installed Medusa code to prove a free order still reads 0 there, so it is not blocked as unpaid.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { calculateOrderChange } = require("@medusajs/order/dist/utils/calculate-order-change")

function originalOrderTotal(order: Record<string, unknown>): number {
  const withTotals = decorateCartTotals({
    currency_code: "usd",
    shipping_methods: [],
    credit_lines: [],
    ...order,
  } as never)
  const summary = calculateOrderChange({ order: withTotals, actions: [], transactions: [] }).summary
  return Number(String(summary.original_order_total))
}

describe("original_order_total of a free order", () => {
  it("is 0 when a 100% promotion covers the items", () => {
    const total = originalOrderTotal({
      items: [{ id: "i1", quantity: 1, unit_price: 20, adjustments: [{ amount: 20 }], tax_lines: [] }],
    })
    expect(total).toBe(0)
    expect(isOrderPaid({ total, payment_collections: [] })).toBe(true)
  })

  it("is 0 when a full-value credit line covers the items", () => {
    const total = originalOrderTotal({
      items: [{ id: "i1", quantity: 1, unit_price: 20, adjustments: [], tax_lines: [] }],
      credit_lines: [{ amount: 20, reference: "store-credit" }],
    })
    expect(total).toBe(0)
    expect(isOrderPaid({ total, payment_collections: [] })).toBe(true)
  })

  it("stays positive for an undiscounted order with no payment", () => {
    const total = originalOrderTotal({
      items: [{ id: "i1", quantity: 1, unit_price: 20, adjustments: [], tax_lines: [] }],
    })
    expect(total).toBe(20)
    expect(isOrderPaid({ total, payment_collections: [] })).toBe(false)
  })
})
