import { buildOrderView } from "../../email/order-view"

const config = { storefrontUrl: "http://localhost:8000", backendUrl: "http://localhost:9100" }
const order = (credit_lines: unknown[]) =>
  ({
    id: "order_1",
    currency_code: "usd",
    total: 103.95,
    item_subtotal: 99,
    shipping_total: 3.99,
    discount_total: 0,
    items: [],
    credit_lines,
  }) as never

describe("order email: payment-method rows", () => {
  it("shows the Cash App fee as +$ and the crypto discount as -$, before the total", () => {
    const fee = buildOrderView(order([{ reference: "payment_method_fee", amount: -4.95 }]), config)
    expect(fee.totals.map(([label]) => label)).toEqual(["Subtotal", "Shipping", "Cash App fee", "Total (tax included)"])
    expect(fee.totals.find(([l]) => l === "Cash App fee")?.[1]).toBe("+$4.95")

    const discount = buildOrderView(order([{ reference: "payment_method_discount", amount: 4.5 }]), config)
    expect(discount.totals.find(([l]) => l === "Crypto discount")?.[1]).toBe("-$4.50")
  })

  it("shows nothing for an order without payment pricing, and leaves store credit alone", () => {
    const plain = buildOrderView(order([{ reference: "store-credit", amount: 7 }]), config)
    expect(plain.totals.map(([label]) => label)).toEqual(["Subtotal", "Shipping", "Store credit", "Total (tax included)"])
  })

  it("prices include tax: there is never a tax row, only the total line says so", () => {
    const withTax = buildOrderView({ ...(order([]) as object), tax_total: 8.18 } as never, config)
    expect(withTax.totals.map(([label]) => label)).toEqual(["Subtotal", "Shipping", "Total (tax included)"])
    expect(withTax.totals.some(([label]) => /^tax$/i.test(label))).toBe(false)
  })
})
