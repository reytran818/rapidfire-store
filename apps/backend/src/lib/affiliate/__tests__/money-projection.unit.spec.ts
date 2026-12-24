import { decorateCartTotals } from "@medusajs/framework/utils"
import { orderMoney } from "../order-load"
import { cartMoney, CART_CREDIT_FIELDS } from "../../loyalty/cart-money"

function medusaTotals(shippingDiscount: number) {
  return decorateCartTotals({
    id: "order_fixture", created_at: "2026-10-01", currency_code: "usd",
    items: [{ id: "item_fixture", unit_price: 100, quantity: 1, is_tax_inclusive: false,
      tax_lines: [{ rate: 10 }], adjustments: [{ amount: 20, is_tax_inclusive: false }] }],
    shipping_methods: [{ id: "shipping_fixture", amount: 10, is_tax_inclusive: false,
      tax_lines: [], adjustments: [{ amount: shippingDiscount, is_tax_inclusive: false }] }],
  } as any) as any
}

it("reads tax-exclusive item discounts from actual Medusa totals without shipping discounts", () => {
  const order = medusaTotals(10)
  expect(Number(order.item_discount_total)).toBe(22)
  expect(Number(order.discount_subtotal)).toBe(30)
  expect(order.item_discount_subtotal).toBeUndefined()
  expect(orderMoney(order)).toMatchObject({ itemSubtotalCents: 10000, discountSubtotalCents: 2000 })
  expect(cartMoney(order).itemBasisCents).toBe(8000)
  expect(CART_CREDIT_FIELDS).toContain("items.discount_subtotal")
})

it("counts discounts on multiple lines before rounding to cents", () => {
  const order = medusaTotals(0)
  order.items = [{ discount_subtotal: 0.004 }, { discount_subtotal: 0.004 }]
  expect(orderMoney(order).discountSubtotalCents).toBe(1)
  expect(cartMoney(order).itemBasisCents).toBe(9999)
})
