import { orderMoney, REWARDS_ORDER_FIELDS } from "../order-load"
import { makeOrder } from "./fakes"

function refundedOrder(refunds: unknown[], refunded = 50) {
  const order = makeOrder({ items: 100, credit: 40, shipping: 12.99, refunded })
  order.tax_total = 10
  order.total = 82.99
  order.payment_collections[0].captured_amount = 82.99
  order.payment_collections[0].payments[0].refunds = refunds
  return order
}

describe("refund allocation reader", () => {
  it("requests the persisted allocation fields", () => {
    expect(REWARDS_ORDER_FIELDS).toEqual(expect.arrayContaining([
      "payment_collections.payments.refunds.id", "payment_collections.payments.refunds.amount",
      "payment_collections.payments.refunds.metadata", "payment_collections.payments.refunds.note",
      "items.is_tax_inclusive", "items.tax_lines.rate", "items.adjustments.amount", "items.adjustments.is_tax_inclusive", "shipping_tax_total",
    ]))
  })
  it("sums only actual refunded non-item money across collections and payments", () => {
    const order = refundedOrder([{ id: "r1", amount: 50, metadata: { rewards_allocation: { items_cents: 5000, shipping_cents: 0, tax_cents: 0, return_links: [] } } }])
    order.payment_collections.push({ captured_amount: 0, refunded_amount: 12.99, payments: [{ refunds: [
      { id: "r2", amount: 12.99, metadata: { rewards_allocation: { items_cents: 0, shipping_cents: 1299, tax_cents: 0, return_links: [] } } },
    ] }] })
    expect(orderMoney(order as never)).toMatchObject({ refundedCents: 6299, refundedNonItemCents: 1299 })
  })
  it.each([
    ["missing allocation", [{ id: "r", amount: 50 }]],
    ["missing rows", []],
    ["negative allocation", [{ id: "r", amount: 50, metadata: { rewards_allocation: { items_cents: 5001, shipping_cents: -1, tax_cents: 0, return_links: [] } } }]],
    ["wrong total", [{ id: "r", amount: 50, metadata: { rewards_allocation: { items_cents: 4999, shipping_cents: 0, tax_cents: 0, return_links: [] } } }]],
    ["fractional cents", [{ id: "r", amount: 50, metadata: { rewards_allocation: { items_cents: 4999.5, shipping_cents: 0.5, tax_cents: 0, return_links: [] } } }]],
    ["overallocated shipping", [{ id: "r", amount: 50, metadata: { rewards_allocation: { items_cents: 0, shipping_cents: 5000, tax_cents: 0, return_links: [] } } }]],
  ])("refuses %s instead of guessing", (_label, refunds) => {
    expect(() => orderMoney(refundedOrder(refunds) as never)).toThrow(/allocation/i)
  })
  it("does not require allocation for cancellation or a full cash refund", () => {
    const order = refundedOrder([], 82.99)
    expect(orderMoney(order as never).refundedCents).toBe(8299)
    order.status = "canceled"
    order.payment_collections[0].refunded_amount = 25
    expect(orderMoney(order as never).refundedCents).toBe(2500)
  })
})


it("values returned items using only item discounts and exact half-up rounding", () => {
  const order = makeOrder({ items: 100, discount: 23 })
  order.item_discount_total = 10
  order.items = [{ unit_price: 50, detail: { quantity: 2, return_received_quantity: 1 } }]
  expect(orderMoney(order as never)).toMatchObject({ discountSubtotalCents: 1000, returnedItemCents: 4500 })
})


it("values returned lines after their own discounts, excluding tax-inclusive prices", () => {
  const order = makeOrder({ items: 150, discount: 50 })
  order.item_subtotal = 0 // Medusa totals use the quantities left after recorded returns.
  order.items = [
    { unit_price: 110, is_tax_inclusive: true, tax_lines: [{ rate: 10 }], adjustments: [], detail: { quantity: 2, return_received_quantity: 1 } },
    { unit_price: 50, is_tax_inclusive: false, tax_lines: [], adjustments: [{ amount: 50, is_tax_inclusive: false }], detail: { quantity: 1, return_received_quantity: 1 } },
  ]
  expect(orderMoney(order as never)).toMatchObject({ itemSubtotalCents: 25000, discountSubtotalCents: 5000, returnedItemCents: 10000 })
})

it("does not count shipping tax twice when validating refunded non-item money", () => {
  const order = refundedOrder([{ id: "r", amount: 24.01, metadata: { rewards_allocation: { items_cents: 0, shipping_cents: 1400, tax_cents: 1001, return_links: [] } } }], 24.01)
  order.shipping_total = 14
  order.shipping_tax_total = 1.01
  order.tax_total = 11.01
  expect(() => orderMoney(order as never)).toThrow(/allocation/i)
})


it("retains the original tax budget after recorded returns reduce current tax totals", () => {
  const order = refundedOrder([{ id: "r", amount: 10, metadata: { rewards_allocation: { items_cents: 0, shipping_cents: 0, tax_cents: 1000, return_links: [] } } }], 10)
  order.item_subtotal = 50
  order.tax_total = 5
  order.items = [{ unit_price: 50, is_tax_inclusive: false, tax_lines: [{ rate: 10 }], adjustments: [], detail: { quantity: 2, return_received_quantity: 1 } }]
  expect(orderMoney(order as never)).toMatchObject({ itemSubtotalCents: 10000, returnedItemCents: 5000, refundedNonItemCents: 1000 })
})

it("keeps cash loss attributed to a return request that was later canceled", () => {
  const order = refundedOrder([{ id: "cash_before_cancel", amount: 25, metadata: { rewards_allocation: {
    items_cents: 2500, shipping_cents: 0, tax_cents: 0, return_links: [{ return_item_id: "canceled_line", amount_cents: 2500 }],
  } } }], 25)
  order.items = [{ id: "item_a", unit_price: 25, is_tax_inclusive: false, adjustments: [], tax_lines: [{ rate: 10 }], detail: { quantity: 4, return_received_quantity: 0 } }]
  order.returns = [{ id: "canceled_request", canceled_at: "2026-10-11T12:00:00Z", items: [{ id: "canceled_line", item_id: "item_a", quantity: 1, received_quantity: 0 }] }]
  expect(orderMoney(order as never).returns).toContainEqual({ id: "canceled_line", valueCents: 2500, receivedCents: 0 })
})

it("rounds received value once across partial receipts on separate returns of a discounted line", () => {
  const order = makeOrder({ items: 3, discount: 0.01 })
  order.items = [{ id: "discounted", unit_price: 1, is_tax_inclusive: false, adjustments: [{ amount: 0.01 }], tax_lines: [], detail: { quantity: 3, return_received_quantity: 2 } }]
  order.returns = [{ id: "return_a", items: [{ id: "line_a", item_id: "discounted", quantity: 2, received_quantity: 1 }] }, { id: "return_b", items: [{ id: "line_b", item_id: "discounted", quantity: 1, received_quantity: 1 }] }]
  expect(orderMoney(order as never).returnedItemCents).toBe(199)
  order.returns.reverse()
  expect(orderMoney(order as never).returnedItemCents).toBe(199)
})

it.each([
  { adjustment: 0.06, basis: 19709, half: 9855 },
  { adjustment: 0, basis: 19818, half: 9909 },
])("partitions the aggregate item basis across tax-inclusive lines with adjustment $adjustment", ({ adjustment, basis, half }) => {
  const order = makeOrder({})
  order.items = Array.from({ length: 20 }, (_, index) => ({
    id: `item_${String(index).padStart(2, "0")}`, unit_price: 10.90, is_tax_inclusive: true,
    tax_lines: [{ rate: 10 }], adjustments: [{ amount: adjustment, is_tax_inclusive: true }],
    detail: { quantity: 1, return_received_quantity: index < 10 ? 1 : 0 },
  }))
  const first = orderMoney(order as never)
  expect(first.itemSubtotalCents - first.discountSubtotalCents).toBe(basis)
  expect(first.returnedItemCents).toBe(half)
  order.items.reverse()
  expect(orderMoney(order as never).returnedItemCents).toBe(half)
  order.items.reverse()
  order.items.forEach((item: any) => { item.detail.return_received_quantity = item.detail.return_received_quantity ? 0 : 1 })
  expect(orderMoney(order as never).returnedItemCents).toBe(basis - half)
  order.items.forEach((item: any) => { item.detail.return_received_quantity = 1 })
  expect(orderMoney(order as never).returnedItemCents).toBe(basis)
  expect(orderMoney(order as never, { itemValueCents: basis + 1 }).returnedItemCents).toBe(basis + 1)
  order.items.reverse()
  expect(orderMoney(order as never).returnedItemCents).toBe(basis)
})

it("recognizes full receipts from return rows without requiring aggregate detail", () => {
  const order = makeOrder({})
  order.items = [{ id: "item_a", unit_price: 10, is_tax_inclusive: false, detail: { quantity: 2 } },
    { id: "item_b", unit_price: 10, is_tax_inclusive: false, detail: { quantity: 1 } }]
  order.returns = [{ id: "return_a", items: [
    { id: "receipt_a", item_id: "item_a", quantity: 2, received_quantity: 2 },
    { id: "receipt_b", item_id: "item_b", quantity: 1, received_quantity: 0 },
  ] }]
  expect(orderMoney(order as never).allItemsReturned).toBe(false)
  order.returns[0].items[1].received_quantity = 1
  expect(orderMoney(order as never).allItemsReturned).toBe(true)
  expect(orderMoney({ ...order, items: [], returns: [] } as never).allItemsReturned).toBe(false)
})

it("preserves an existing refund link at the original unrounded request ceiling", () => {
  const order = makeOrder({ refunded: 9.86 })
  order.items = Array.from({ length: 20 }, (_, index) => ({
    id: `item_${String(index).padStart(2, "0")}`, unit_price: 10.90, is_tax_inclusive: true,
    tax_lines: [{ rate: 10 }], adjustments: [{ amount: 0.06, is_tax_inclusive: true }], detail: { quantity: 1 },
  }))
  order.returns = [{ id: "return_a", items: [{ id: "receipt_a", item_id: "item_00", quantity: 1, received_quantity: 1 }] }]
  order.payment_collections[0].payments[0].refunds = [{ id: "refund_a", amount: 9.86, metadata: { rewards_allocation: {
    items_cents: 986, shipping_cents: 0, tax_cents: 0, return_links: [{ return_item_id: "receipt_a", amount_cents: 986 }],
  } } }]
  expect(orderMoney(order as never).returns).toContainEqual({ id: "receipt_a", valueCents: 986, receivedCents: 985 })
})

describe("sub-cent refund rows in one collection", () => {
  const items = (cents: number) => ({ rewards_allocation: { items_cents: cents, shipping_cents: 0, tax_cents: 0, return_links: [] } })
  function settled(amounts: number[], refunded: number, captured = 30.012) {
    const order = refundedOrder(amounts.map((amount, index) => ({ id: `r${index + 1}`, amount, metadata: items(Math.round(amount * 100)) })), refunded)
    order.payment_collections[0].captured_amount = captured
    return order
  }
  it("rounds the collection once and shares its cents across rows deterministically", () => {
    const money = orderMoney(settled([10.004, 10.004], 20.008) as never)
    expect(money.refundedCents).toBe(2001)
    expect(money.refunds.map((row) => [row.id, row.amountCents, row.allocation?.items_cents])).toEqual([["r1", 1001, 1001], ["r2", 1000, 1000]])
    expect(money.refunds.reduce((sum, row) => sum + row.amountCents, 0)).toBe(money.refundedCents)
  })
  it("takes a rounded-up cent back from a row when the exact sum rounds lower", () => {
    const money = orderMoney(settled([10.006, 10.006, 10.006], 30.018, 40.018) as never)
    expect(money.refundedCents).toBe(3002)
    expect(money.refunds.map((row) => row.amountCents)).toEqual([1001, 1001, 1000])
    expect(money.refunds.map((row) => row.allocation?.items_cents)).toEqual([1001, 1001, 1000])
  })
  it("keeps whole-cent rows unchanged", () => {
    const money = orderMoney(settled([10, 5.25], 15.25) as never)
    expect(money.refunds.map((row) => [row.amountCents, row.allocation?.items_cents])).toEqual([[1000, 1000], [525, 525]])
  })
  it("still refuses rows that do not account for the collection total", () => {
    expect(() => orderMoney(settled([10.004, 10.004], 20.018) as never)).toThrow(/incomplete/)
  })
})
