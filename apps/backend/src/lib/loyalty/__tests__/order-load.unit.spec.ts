import { loadRewardsOrder, orderMoney, friendOwedCents, REWARDS_ORDER_FIELDS } from "../order-load"
import { remainingReward } from "../../../modules/loyalty/lib/earn"
import { FakeLoyaltyService, makeOrder, makeScope } from "./fakes"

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
  // "returns.items.id" in this query makes Medusa drop the quantity of the order's own items: see REWARDS_ORDER_FIELDS.
  it("names no field of nested items, which would empty the order's own items", () => {
    expect(REWARDS_ORDER_FIELDS.filter((field) => /.\.items\./.test(field))).toEqual([])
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
  ])("refuses %s instead of guessing", (_label, refunds) => {
    expect(() => orderMoney(refundedOrder(refunds) as never)).toThrow(/allocation/i)
  })
  it("reads booked shipping as shipping, also when the order has less of it by now", () => {
    const order = refundedOrder([{ id: "r", amount: 50, metadata: { rewards_allocation: { items_cents: 0, shipping_cents: 5000, tax_cents: 0, return_links: [] } } }])
    expect(orderMoney(order as never)).toMatchObject({ refundedCents: 5000, refundedNonItemCents: 5000, returnedItemCents: 0 })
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

it("does not count shipping tax twice", () => {
  const order = makeOrder({ items: 100 })
  order.shipping_total = 14
  order.shipping_tax_total = 1.01
  order.tax_total = 11.01
  expect(orderMoney(order as never)).toMatchObject({ shippingCents: 1299, taxCents: 1101 })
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
  expect(orderMoney(order as never).returns).toContainEqual(expect.objectContaining({ id: "canceled_line", valueCents: 2500, receivedCents: 0 }))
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

describe("returns that staff recorded in an unusual way", () => {
  type Links = Array<[string, number]>
  // Two lines of an order: `quantity` x $30 with the returns under test, and one of $45.
  function returnedOrder(quantity: number, received: number, returns: unknown[], refund?: { amount: number; links: Links }) {
    const order = makeOrder({ items: quantity * 30 + 45, shipping: 12.99, refunded: refund?.amount })
    order.items = [
      { id: "line_a", unit_price: 30, is_tax_inclusive: true, adjustments: [], tax_lines: [], detail: { quantity, return_received_quantity: received } },
      { id: "line_b", unit_price: 45, is_tax_inclusive: true, adjustments: [], tax_lines: [], detail: { quantity: 1, return_received_quantity: 0 } },
    ]
    order.returns = returns
    if (refund) order.payment_collections[0].payments[0].refunds = [{ id: "refund", amount: refund.amount, metadata: { rewards_allocation: {
      items_cents: refund.amount * 100, shipping_cents: 0, tax_cents: 0, return_links: refund.links.map(([return_item_id, amount_cents]) => ({ return_item_id, amount_cents })),
    } } }]
    return order as never
  }
  const back = (n: number, quantity: number, received_quantity: number, canceled_at: string | null = null) =>
    ({ id: `return_${n}`, canceled_at, items: [{ id: `back_${n}`, item_id: "line_a", quantity, received_quantity }] })
  /** The value of the goods the customer gave back or got money for, in cents: the reward for them is taken back. */
  function lostCents(order: never) {
    const { returns, refunds, itemSubtotalCents: itemValueCents, shippingCents, taxCents, capturedCents } = orderMoney(order)
    const { refundedRatio } = remainingReward({ earnedCents: 0, itemValueCents, shippingCents, taxCents, storeCreditCents: 0, capturedCents, returns, refunds })
    return Math.round(refundedRatio * itemValueCents)
  }

  it("counts at most the units bought when a second return asks for units that are already back", () => {
    const returns = [back(1, 1, 1), back(2, 2, 1)]
    expect(orderMoney(returnedOrder(2, 2, returns)).returnedItemCents).toBe(6000)
    expect(orderMoney(returnedOrder(2, 2, returns, { amount: 60, links: [["back_1", 3000], ["back_2", 3000]] })).returns).toMatchObject([
      { id: "back_1", valueCents: 3000, receivedCents: 3000 }, { id: "back_2", valueCents: 6000, receivedCents: 3000 },
    ])
  })
  it("accepts a parcel received on the wrong one of two open returns, whichever way its refund is linked", () => {
    const returns = [back(1, 1, 4), back(2, 3, 0)]
    expect(orderMoney(returnedOrder(5, 4, returns, { amount: 120, links: [["back_1", 12000]] })).returns).toMatchObject([
      { id: "back_1", valueCents: 12000, receivedCents: 12000 }, { id: "back_2", valueCents: 9000, receivedCents: 0 },
    ])
    // Four units came back and were paid for once: $120, not the whole order.
    for (const links of [[["back_1", 12000]], [["back_1", 3000], ["back_2", 9000]], [["back_2", 9000], ["back_1", 1000]]] as Links[]) {
      const linked = links.reduce((sum, [, cents]) => sum + cents, 0)
      expect(lostCents(returnedOrder(5, 4, returns, { amount: 120, links }))).toBe(12000 + 12000 - linked)
    }
  })
  it("never refuses a booked refund when its units later count on another return", () => {
    // The parcel of four was received on the second return and refunded there. To close the first return, staff received
    // its three units too: seven recorded, five bought.
    const returns = [back(1, 3, 3), back(2, 1, 4)]
    expect(lostCents(returnedOrder(5, 7, returns, { amount: 120, links: [["back_2", 12000]] }))).toBe(15000)
    // A line that was taken off the order, and a return line that no longer exists.
    const removed = { id: "return_3", items: [{ id: "back_3", item_id: "line_removed", quantity: 1, received_quantity: 0 }] }
    expect(lostCents(returnedOrder(5, 0, [removed], { amount: 30, links: [["back_3", 3000]] }))).toBe(3000)
    expect(lostCents(returnedOrder(5, 0, [], { amount: 30, links: [["back_gone", 3000]] }))).toBe(3000)
  })
  it("still counts money paid ahead for a return that is on its way beside the units that came back", () => {
    expect(lostCents(returnedOrder(5, 1, [back(1, 1, 1), back(2, 3, 0)], { amount: 90, links: [["back_2", 9000]] }))).toBe(12000)
    // Only the unit that is among the received ones meanwhile is no longer added.
    expect(lostCents(returnedOrder(5, 2, [back(1, 1, 2), back(2, 3, 0)], { amount: 90, links: [["back_2", 9000]] }))).toBe(12000)
  })
  it("counts no unit twice when returns ask for more than is still out", () => {
    // Two bought, one back, and then a return for two: both units are back, and the refund for both is linked to it.
    expect(lostCents(returnedOrder(2, 2, [back(1, 1, 1), back(2, 2, 1)], { amount: 60, links: [["back_2", 6000]] }))).toBe(6000)
    // Three bought, two back and refunded in advance on two more returns, although only one unit can still come.
    expect(lostCents(returnedOrder(3, 2, [back(1, 2, 2), back(2, 1, 0), back(3, 1, 0)], { amount: 60, links: [["back_2", 3000], ["back_3", 3000]] }))).toBe(9000)
  })
  it("gives the refund of a canceled return to the return that replaced it", () => {
    const canceled = back(1, 2, 0, "2026-10-11T12:00:00Z")
    expect(lostCents(returnedOrder(4, 0, [canceled], { amount: 60, links: [["back_1", 6000]] }))).toBe(6000)
    expect(lostCents(returnedOrder(4, 2, [canceled, back(2, 2, 2)], { amount: 60, links: [["back_1", 6000]] }))).toBe(6000)
  })
  it("never counts more than the line, however many units were received", () => {
    expect(orderMoney(returnedOrder(2, 6, [1, 2, 3].map((n) => back(n, 2, 2))))).toMatchObject({ returnedItemCents: 6000, allItemsReturned: false })
  })
  it("counts every round of a return on that return, damaged units too", async () => {
    const received = (quantity: unknown, reference_id = "line_a", action = "RECEIVE_RETURN_ITEM") => ({ action, details: { reference_id, quantity } })
    // Medusa keeps only the last round on the line of a return. return_2 had a round of one before this one; it is the
    // refund for return_1, still short of two units, that was paid ahead.
    const order = returnedOrder(6, 4, [back(1, 3, 1), back(2, 3, 2), back(3, 1, 0)], { amount: 90, links: [["back_1", 9000]] }) as Record<string, unknown>
    order.rounds = [
      { return_id: "return_1", actions: [received(1)] },
      { return_id: "return_2", actions: [received(1, "line_a", "RECEIVE_DAMAGED_RETURN_ITEM"), received(1, "line_b"), received(4, "line_a", "SHIPPING_ADD")] },
      { return_id: "return_2", actions: [received(1), received(1, "line_a", "RECEIVE_DAMAGED_RETURN_ITEM"), received(undefined)] },
    ]
    const { scope } = makeScope(new FakeLoyaltyService(), { order_1: order })
    const read = (await loadRewardsOrder(scope as never, "order_1"))!
    expect(read.returns!.map((row) => row.items![0].received_quantity)).toEqual([1, 3, 0])
    expect(lostCents(read as never)).toBe(18000)
  })
  it("still counts received units that no return row explains, without a link", () => {
    expect(orderMoney(returnedOrder(4, 2, [back(1, 2, 0)])).returns).toMatchObject([
      { id: "back_1", valueCents: 6000, receivedCents: 0 }, { id: "unattributed-return:line_a", valueCents: 6000, receivedCents: 6000 },
    ])
  })
  it("reads any mix of returns and booked refunds, and never counts more than came back or was bought", () => {
    let seed = 1225
    const upTo = (max: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % (max + 1) }
    for (let sample = 0; sample < 1000; sample++) {
      const quantity = 1 + upTo(5)
      const returns = Array.from({ length: upTo(4) }, (_, n) => ({
        id: `return_${n}`, canceled_at: upTo(4) ? null : "2026-10-11T12:00:00Z",
        items: [{ id: `back_${upTo(9)}_${n}`, item_id: upTo(9) ? "line_a" : "line_removed", quantity: 1 + upTo(6), received_quantity: upTo(6) }],
      }))
      const rows = returns.filter((row) => row.items[0].item_id === "line_a").reduce((sum, row) => sum + row.items[0].received_quantity, 0)
      const detail = upTo(7)
      const money = orderMoney(returnedOrder(quantity, detail, returns))
      const received = 3000 * Math.min(quantity, Math.max(rows, detail))
      expect(money.returnedItemCents).toBe(received)
      for (const row of money.returns) expect(row.receivedCents).toBeLessThanOrEqual(row.valueCents)

      // Any booked refund short of the whole cash, linked in any way, also to units that count elsewhere by now.
      const paid = Math.min(quantity * 30 + 40, upTo(6) * 30)
      let left = paid * 100
      const links = returns.flatMap((row): Links => {
        const cents = Math.min(left, upTo(6) * 3000)
        left -= cents
        return cents ? [[row.items[0].id, cents]] : []
      })
      const lost = lostCents(returnedOrder(quantity, detail, returns, paid ? { amount: paid, links } : undefined))
      const goods = quantity * 3000 + 4500
      expect(lost).toBeGreaterThanOrEqual(Math.max(received, paid * 100))
      expect(lost).toBeLessThanOrEqual(Math.min(goods, received + paid * 100))
      // Money linked to the returns of the line never counts for more goods than the line has. Units that no return names stay on their own.
      const unnamed = 3000 * Math.max(0, Math.min(quantity, detail) - rows)
      const linked = links.reduce((sum, [id, cents]) => sum + (returns.some((row) => row.items[0].id === id && row.items[0].item_id === "line_a") ? cents : 0), 0)
      expect(lost).toBeLessThanOrEqual(Math.max(quantity * 3000, linked) + unnamed + paid * 100 - linked)
    }
  })
  it("still refuses rows without readable quantities", () => {
    const returns = [{ id: "return_1", items: [{ id: "back_1", item_id: "line_a", quantity: undefined, received_quantity: 1 }] }]
    expect(() => orderMoney(returnedOrder(2, 1, returns))).toThrow("Return quantities could not be read")
  })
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
  expect(orderMoney(order as never).returns).toContainEqual(expect.objectContaining({ id: "receipt_a", valueCents: 986, receivedCents: 985 }))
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

it("leaves the ordinary total as main reads it, and the friend path takes the larger of cart and current total", () => {
  const order = refundedOrder([{ id: "r", amount: 20, metadata: { rewards_allocation:
    { items_cents: 2000, shipping_cents: 0, tax_cents: 0, return_links: [] } } }], 20)
  order.total = 62.99
  order.cart.total = 82.99
  // Ordinary cash back and affiliate commission never read the cart total.
  expect(orderMoney(order as never).totalCents).toBe(6299)
  expect(REWARDS_ORDER_FIELDS).toContain("cart.total")
  // Friend path: refund credit lines are put back, then the larger value wins.
  order.credit_lines.push({ reference: "refund", amount: 20 })
  expect(friendOwedCents(order as never)).toBe(8299)
  // An edit up makes the order larger than the frozen cart total.
  order.total = 102.99
  expect(friendOwedCents(order as never)).toBe(12299)
  // An edit down never lowers what the cart was paid for; unsure waits.
  order.total = 40
  order.credit_lines.length = 0
  expect(friendOwedCents(order as never)).toBe(8299)
  order.cart.total = null
  expect(friendOwedCents(order as never)).toBeNull()
})
