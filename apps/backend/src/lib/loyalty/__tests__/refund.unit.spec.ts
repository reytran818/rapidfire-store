import { prepareAllocatedRefund, recordRefundAllocation } from "../refund"
import { orderMoney } from "../order-load"
import { remainingReward } from "../../../modules/loyalty/lib/earn"
import { allocationNote } from "../../../modules/loyalty/lib/refund-allocation"
import { FakeLoyaltyService, makeOrder, makeScope } from "./fakes"

function setup() {
  const order = makeOrder({ items: 100, credit: 40, shipping: 12.99 })
  order.tax_total = 10
  order.total = 82.99
  order.payment_collections[0].captured_amount = 82.99
  const service = new FakeLoyaltyService()
  const { scope } = makeScope(service, { order_1: order })
  return { order, service, scope }
}

describe("refund allocation before money moves", () => {
  it.each([
    ["items", 50, { items_cents: 5000, shipping_cents: 0, tax_cents: 0, return_links: [] }],
    ["shipping", 12.99, { items_cents: 0, shipping_cents: 1299, tax_cents: 0, return_links: [] }],
    ["tax", 10, { items_cents: 0, shipping_cents: 0, tax_cents: 1000, return_links: [] }],
    ["mixed", 72.99, { items_cents: 5000, shipping_cents: 1299, tax_cents: 1000, return_links: [] }],
  ])("persists %s allocation in refund metadata while retaining the human note", async (_name, amount, allocation) => {
    const { scope } = setup()
    const note = allocationNote(allocation, "Refund allocation")
    expect(await prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount, note })).toMatchObject({ amount, note: "Refund allocation", metadata: { rewards_allocation: allocation } })
  })
  it.each([undefined, "A generic note", "rewards-refund-v1:{}"])("refuses an ambiguous partial refund note %s", async (note) => {
    const { scope } = setup()
    await expect(prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 50, note })).rejects.toThrow(/allocation/i)
  })
  it("allows full cash refunds without allocation, including after an unattributed partial refund", async () => {
    const { order, scope } = setup()
    order.payment_collections[0].refunded_amount = 25
    expect(await prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 57.99 })).toMatchObject({ amount: 57.99 })
  })
  it("preserves the widget envelope and readable note after an unattributed $25 refund", async () => {
    const { order, scope } = setup()
    order.payment_collections[0].refunded_amount = 25
    order.payment_collections[0].payments[0].refunds = [{ id: "earlier", amount: 25 }]
    const allocation = { items_cents: 3500, shipping_cents: 1299, tax_cents: 1000, return_links: [] }
    expect(await prepareAllocatedRefund(scope as never, "order_1", {
      payment_id: "pay_1", amount: 57.99, note: allocationNote(allocation, "Remaining cash"),
    })).toMatchObject({ amount: 57.99, note: "Remaining cash", metadata: { rewards_allocation: allocation } })
  })
  it.each([0, 1, 2])("allows an explicit final cash refund with historical attribution missing at position %i", async (missing) => {
    for (const credit of [0, 40]) for (const legacy of [false, true]) for (const split of [false, true]) {
      const { order, scope } = setup()
      order.credit_lines = [{ reference: "store-credit", amount: credit }]
      order.total = 122.99 - credit
      order.payment_collections[0].captured_amount = order.total
      order.payment_collections[0].refunded_amount = 25
      order.payment_collections[0].payments[0].refunds = [5, 10, 10].map((amount, index) => ({
        id: `earlier_${index}`, amount,
        ...(index === missing ? legacy ? { metadata: { rewards_allocation: { items_cents: amount * 100, shipping_cents: 0, tax_cents: 0 } } } : {}
          : { note: allocationNote({ items_cents: amount * 100, shipping_cents: 0, tax_cents: 0, return_links: [] }) }),
      }))
      if (split) {
        const refunds = order.payment_collections[0].payments[0].refunds
        order.payment_collections = refunds.map((refund, index) => ({
          captured_amount: index === 0 ? order.total - 20 : 10, refunded_amount: refund.amount,
          payments: [{ id: `pay_${index + 1}`, refunds: [refund] }],
        }))
      }
      const allocation = { items_cents: (75 - credit) * 100, shipping_cents: 1299, tax_cents: 1000, return_links: [] }
      const amount = (9799 - credit * 100) / 100
      const result = await prepareAllocatedRefund(scope as never, "order_1", {
        payment_id: "pay_1", amount, note: allocationNote(allocation, "Remaining cash refunded"),
      })
      expect(result).toMatchObject({ amount, note: "Remaining cash refunded", metadata: { rewards_allocation: allocation } })
      await expect(prepareAllocatedRefund(scope as never, "order_1", {
        payment_id: "pay_1", amount: amount - 0.01,
        note: allocationNote({ ...allocation, items_cents: allocation.items_cents - 1 }),
      })).rejects.toThrow(/allocation|attribution/i)
    }
  })
  it.each([
    { items_cents: 3500, shipping_cents: 1299, tax_cents: 999, return_links: [] },
    { items_cents: 3400, shipping_cents: 1399, tax_cents: 1000, return_links: [] },
    { items_cents: 3500, shipping_cents: 1299, tax_cents: 1000, return_links: [{ return_item_id: "foreign", amount_cents: 100 }] },
  ])("still refuses an invalid explicit final allocation %j", async (allocation) => {
    const { order, scope } = setup()
    order.payment_collections[0].refunded_amount = 25
    order.payment_collections[0].payments[0].refunds = [{ id: "earlier", amount: 25 }]
    await expect(prepareAllocatedRefund(scope as never, "order_1", {
      payment_id: "pay_1", amount: 57.99, note: allocationNote(allocation),
    })).rejects.toThrow(/allocation|attribution|return/i)
  })
  it.each([false, true])("keeps known shipping budgets for final refunds with a separate attribution gap, legacy: %s", async (legacy) => {
    const { order, scope } = setup()
    order.payment_collections[0].refunded_amount = 25
    order.payment_collections[0].payments[0].refunds = [
      { id: "gap", amount: 10 },
      { id: "known", amount: 15, metadata: { rewards_allocation: {
        items_cents: 201, shipping_cents: 1299, tax_cents: 0, ...(legacy ? {} : { return_links: [] }),
      } } },
    ]
    await expect(prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 57.99,
      note: allocationNote({ items_cents: 3500, shipping_cents: 1299, tax_cents: 1000, return_links: [] }),
    })).rejects.toThrow(/shipping|allocation/i)
    const allocation = { items_cents: 4799, shipping_cents: 0, tax_cents: 1000, return_links: [] }
    expect(await prepareAllocatedRefund(scope as never, "order_1", {
      payment_id: "pay_1", amount: 57.99, note: allocationNote(allocation),
    })).toMatchObject({ metadata: { rewards_allocation: allocation } })
  })
  it("refuses repeated shipping and tax allocation across partial refunds", async () => {
    const { order, scope } = setup()
    order.payment_collections[0].refunded_amount = 12.99
    order.payment_collections[0].payments[0].refunds = [{ id: "r1", amount: 12.99,
      note: allocationNote({ items_cents: 0, shipping_cents: 1299, tax_cents: 0, return_links: [] }) }]
    await expect(prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 1,
      note: allocationNote({ items_cents: 0, shipping_cents: 100, tax_cents: 0, return_links: [] }) })).rejects.toThrow(/shipping|allocation/i)
  })
  it("holds no refund up over tax and shipping that were booked before a line was removed", async () => {
    const { order, scope } = setup()
    // The refund of a line with its tax and all of the shipping. Then that line was taken off the order, and with it its tax.
    order.payment_collections[0].refunded_amount = 45.99
    order.payment_collections[0].payments[0].refunds = [{ id: "r1", amount: 45.99, metadata: { rewards_allocation: { items_cents: 3000, shipping_cents: 1299, tax_cents: 300, return_links: [] } } }]
    order.tax_total = 1
    order.shipping_total = 5
    const refund = (items_cents: number, shipping_cents: number, tax_cents: number) => prepareAllocatedRefund(scope as never, "order_1", {
      payment_id: "pay_1", amount: (items_cents + shipping_cents + tax_cents) / 100, note: allocationNote({ items_cents, shipping_cents, tax_cents, return_links: [] }) })
    await expect(refund(1000, 0, 0)).resolves.toMatchObject({ amount: 10 })
    await expect(refund(1000, 0, 1)).rejects.toThrow("If a line was removed from this order, enter this tax under Items")
    await expect(refund(1000, 1, 0)).rejects.toThrow("exceeds the order's shipping")
    expect(remainingReward({ ...orderMoney(order as never), earnedCents: 100, itemValueCents: 5000, storeCreditCents: 0 }).targetNetCents).toBe(40)
  })
  it("leaves ordinary refund notes compatible when rewards are off and no earning exists", async () => {
    const { scope, service } = setup()
    service.settings.program_enabled = false
    expect(await prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 50, note: "Refund" })).toMatchObject({ note: "Refund" })
  })
})


describe("existing unattributed refunds", () => {
  it("records a missing allocation once, preserving the refund's amount and human note", async () => {
    const { order, scope } = setup()
    const refund = { id: "refund_old", amount: 50, note: "Refund", metadata: { existing: "preserved" } }
    order.payment_collections[0].refunded_amount = 50
    order.payment_collections[0].payments[0].refunds = [refund]
    const updateRefunds = jest.fn(async (data) => { Object.assign(refund, data); return refund })
    const paymentScope = { resolve: (key: string) => key === "payment" ? { retrievePayment: async () => ({ refunds: [refund] }), updateRefunds } : scope.resolve(key) }
    const allocation = { items_cents: 5000, shipping_cents: 0, tax_cents: 0, return_links: [] }
    await recordRefundAllocation(paymentScope as never, "order_1", "pay_1", "refund_old", allocation)
    expect(updateRefunds).toHaveBeenCalledWith({ id: "refund_old", metadata: { existing: "preserved", rewards_allocation: allocation } })
    expect(refund.amount).toBe(50)
    expect(refund.note).toBe("Refund")
    await recordRefundAllocation(paymentScope as never, "order_1", "pay_1", "refund_old", allocation)
    expect(updateRefunds).toHaveBeenCalledTimes(1)
    await expect(recordRefundAllocation(paymentScope as never, "order_1", "pay_1", "refund_old",
      { items_cents: 3701, shipping_cents: 1299, tax_cents: 0, return_links: [] })).rejects.toThrow(/already|immutable/i)
  })
  it("rejects a refund belonging to another payment", async () => {
    const { scope } = setup()
    const paymentScope = { resolve: (key: string) => key === "payment" ? { retrievePayment: async () => ({ refunds: [] }) } : scope.resolve(key) }
    await expect(recordRefundAllocation(paymentScope as never, "order_1", "pay_1", "foreign_refund",
      { items_cents: 5000, shipping_cents: 0, tax_cents: 0, return_links: [] })).rejects.toThrow(/not found/i)
  })
})


it.each(["guest", "legacy"])("keeps generic refunds compatible for excluded %s orders", async (kind) => {
  const { scope, order } = setup()
  if (kind === "guest") order.customer.has_account = false
  else { order.custom_display_id = "123"; order.metadata = { legacy_order_id: "import", legacy_order_number: "123" } }
  expect(await prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 50, note: "Refund" })).toMatchObject({ note: "Refund" })
})

it("still requires allocation after rewards are switched off when an earning exists", async () => {
  const { scope, service } = setup()
  service.settings.program_enabled = false
  service.earnings.push({ order_id: "order_1", earned_cents: 120 })
  await expect(prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 50 })).rejects.toThrow(/allocation/i)
})


it("requires explicit return attribution even when there is no shipping or tax", async () => {
  const { scope, order } = setup()
  order.shipping_total = 0
  order.tax_total = 0
  order.total = 60
  order.payment_collections[0].captured_amount = 60
  await expect(prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 50, note: "Refund" })).rejects.toThrow(/allocation|attribution/i)
})


it("does not allocate tax-inclusive shipping twice with a separate tax refund", async () => {
  const { scope, order } = setup()
  order.shipping_total = 14
  order.shipping_tax_total = 1.01
  order.tax_total = 11.01
  await expect(prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 25.01,
    note: allocationNote({ items_cents: 0, shipping_cents: 1400, tax_cents: 1101, return_links: [] }) })).rejects.toThrow(/allocation|shipping/i)
})


it("keeps generic refunds compatible for payments made before rewards began", async () => {
  const { scope, service } = setup()
  service.settings.program_enabled_since = "2026-10-12T00:00:00Z"
  expect(await prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 50, note: "Refund" })).toMatchObject({ note: "Refund" })
})

describe("persisted return overlap", () => {
  function linkedOrder() {
    const result = setup()
    result.order.items = [{ id: "item_a", unit_price: 25, is_tax_inclusive: false, adjustments: [], tax_lines: [{ rate: 10 }], detail: { quantity: 4, return_received_quantity: 1 } }]
    result.order.returns = [{ id: "return_1", items: [{ id: "return_a", item_id: "item_a", quantity: 1, received_quantity: 1 }] }]
    return result
  }
  it.each([{ return_links: [] }, { return_links: [{ return_item_id: "return_a", amount_cents: 1000 }] }])("preserves explicit overlap %j in the cash refund transaction", async ({ return_links }) => {
    const { scope } = linkedOrder()
    const allocation = { items_cents: 2500, shipping_cents: 0, tax_cents: 0, return_links }
    expect(await prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 25, note: allocationNote(allocation) })).toMatchObject({ metadata: { rewards_allocation: allocation } })
  })
  it.each([
    { return_links: [{ return_item_id: "foreign", amount_cents: 1000 }] },
    { return_links: [{ return_item_id: "return_a", amount_cents: 2501 }] },
  ])("refuses invalid overlap %j before money moves", async ({ return_links }) => {
    const { scope } = linkedOrder()
    await expect(prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 30,
      note: allocationNote({ items_cents: 3000, shipping_cents: 0, tax_cents: 0, return_links }),
    })).rejects.toThrow(/return|attribution/i)
  })
  it("limits split cash refunds against the same return line across payments", async () => {
    const { order, scope } = linkedOrder()
    order.payment_collections[0].refunded_amount = 20
    order.payment_collections[0].payments[0].refunds = [{ id: "r1", amount: 20, metadata: { rewards_allocation: {
      items_cents: 2000, shipping_cents: 0, tax_cents: 0, return_links: [{ return_item_id: "return_a", amount_cents: 2000 }],
    } } }]
    await expect(prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 10,
      note: allocationNote({ items_cents: 1000, shipping_cents: 0, tax_cents: 0, return_links: [{ return_item_id: "return_a", amount_cents: 1000 }] }),
    })).rejects.toThrow(/return|attribution/i)
  })
  it("lets every later refund through when the units of a booked one moved to another return", async () => {
    // Two units came back on return_2 and were refunded there; closing return_1 with its three moved them away.
    const { order, scope } = linkedOrder()
    order.items[0].detail.return_received_quantity = 5
    order.returns = [
      { id: "return_1", items: [{ id: "return_a", item_id: "item_a", quantity: 3, received_quantity: 3 }] },
      { id: "return_2", items: [{ id: "return_b", item_id: "item_a", quantity: 1, received_quantity: 2 }] },
    ]
    const old = { id: "old", amount: 10, metadata: { rewards_allocation: { items_cents: 1000, shipping_cents: 0, tax_cents: 0 } } }
    order.payment_collections[0].refunded_amount = 60
    order.payment_collections[0].payments[0].refunds = [{ id: "r1", amount: 50, metadata: { rewards_allocation: {
      items_cents: 5000, shipping_cents: 0, tax_cents: 0, return_links: [{ return_item_id: "return_b", amount_cents: 5000 }],
    } } }, old]
    const updateRefunds = jest.fn(async (data) => { Object.assign(old, data); return old })
    const paymentScope = { resolve: (key: string) => key === "payment" ? { retrievePayment: async () => ({ refunds: [old] }), updateRefunds } : scope.resolve(key) }
    // An older refund without its links can still be completed, and money for the full return is still refused.
    await expect(recordRefundAllocation(paymentScope as never, "order_1", "pay_1", "old", { items_cents: 1000, shipping_cents: 0, tax_cents: 0,
      return_links: [{ return_item_id: "return_b", amount_cents: 1000 }] })).rejects.toThrow(/exceeds/)
    await recordRefundAllocation(paymentScope as never, "order_1", "pay_1", "old", { items_cents: 1000, shipping_cents: 0, tax_cents: 0, return_links: [] })
    const refund = (amount: number, items_cents: number, shipping_cents: number, tax_cents: number, return_links: Array<{ return_item_id: string; amount_cents: number }> = []) =>
      prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount, note: allocationNote({ items_cents, shipping_cents, tax_cents, return_links }) })
    await expect(refund(12.99, 0, 1299, 0)).resolves.toMatchObject({ amount: 12.99 })
    await expect(refund(10, 1000, 0, 0, [{ return_item_id: "return_a", amount_cents: 1000 }])).resolves.toMatchObject({ amount: 10 })
    await expect(refund(10, 1000, 0, 0, [{ return_item_id: "return_b", amount_cents: 1000 }])).rejects.toThrow(/exceeds/)
    // All the rest, with and without saying what it was for.
    await expect(refund(22.99, 0, 1299, 1000)).resolves.toMatchObject({ amount: 22.99 })
    await expect(prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 22.99 })).resolves.toMatchObject({ amount: 22.99 })
  })
  it("upgrades old totals once without rewriting them or the original human note", async () => {
    const { order, scope } = linkedOrder()
    const refund = { id: "old", amount: 25, note: "Original note", metadata: { rewards_allocation: { items_cents: 2500, shipping_cents: 0, tax_cents: 0 } } }
    order.payment_collections[0].refunded_amount = 25
    order.payment_collections[0].payments[0].refunds = [refund]
    const updateRefunds = jest.fn(async (data) => { Object.assign(refund, data); return refund })
    const paymentScope = { resolve: (key: string) => key === "payment" ? { retrievePayment: async () => ({ refunds: [refund] }), updateRefunds } : scope.resolve(key) }
    await expect(recordRefundAllocation(paymentScope as never, "order_1", "pay_1", "old", { items_cents: 2000, shipping_cents: 500, tax_cents: 0, return_links: [] })).rejects.toThrow(/immutable|original|totals/i)
    const allocation = { items_cents: 2500, shipping_cents: 0, tax_cents: 0, return_links: [{ return_item_id: "return_a", amount_cents: 2500 }] }
    await recordRefundAllocation(paymentScope as never, "order_1", "pay_1", "old", allocation)
    expect(refund.metadata.rewards_allocation).toEqual(allocation)
    expect(refund.note).toBe("Original note")
    await recordRefundAllocation(paymentScope as never, "order_1", "pay_1", "old", allocation)
    expect(updateRefunds).toHaveBeenCalledTimes(1)
  })
})

describe("refund after two settled sub-cent refunds in one collection", () => {
  it("allows a further allocated partial refund", async () => {
    const { order, scope } = setup()
    order.payment_collections[0].captured_amount = 30.012
    order.payment_collections[0].refunded_amount = 20.008
    order.payment_collections[0].payments[0].refunds = ["r1", "r2"].map((id) => ({
      id, amount: 10.004, metadata: { rewards_allocation: { items_cents: 1000, shipping_cents: 0, tax_cents: 0, return_links: [] } },
    }))
    const allocation = { items_cents: 500, shipping_cents: 0, tax_cents: 0, return_links: [] }
    expect(await prepareAllocatedRefund(scope as never, "order_1", { payment_id: "pay_1", amount: 5, note: allocationNote(allocation) }))
      .toMatchObject({ amount: 5, metadata: { rewards_allocation: allocation } })
  })
})
