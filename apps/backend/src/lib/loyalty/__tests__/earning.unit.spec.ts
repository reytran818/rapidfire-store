import { reconcileOrderRewards, reconcileRewardsBatch } from "../earning"
import { FakeLoyaltyService, makeOrder, makeScope } from "./fakes"

const NOW = new Date("2026-10-11T12:00:00Z")

function setup(orderOpts: Parameters<typeof makeOrder>[0] = {}, settings: Partial<FakeLoyaltyService["settings"]> = {}) {
  const service = new FakeLoyaltyService()
  Object.assign(service.settings, settings)
  const orders: Record<string, any> = { order_1: makeOrder(orderOpts) }
  const { scope } = makeScope(service, orders)
  const run = (id = "order_1", now = NOW) => reconcileOrderRewards(scope as never, id, now)
  const balance = () => service.accounts[0]?.store_credit_cents ?? 0
  return { service, orders, scope, run, balance }
}

function recordMatchingReturn(order: any, cents: number) {
  const item = order.items[0]
  item.id = "item_fixture"
  const quantity = cents / (Number(item.unit_price) * 100)
  order.returns = [{ id: "return_fixture", items: [{ id: "return_line", item_id: item.id, quantity, received_quantity: quantity }] }]
}
function itemRefund(order: any, cents: number, matched = false) {
  if (matched) recordMatchingReturn(order, cents)
  order.payment_collections[0].payments[0].refunds = [{ id: "item_refund", amount: cents / 100, metadata: { rewards_allocation: {
    items_cents: cents, shipping_cents: 0, tax_cents: 0,
    return_links: matched ? [{ return_item_id: "return_line", amount_cents: cents }] : [],
  } } }]
}

describe("earning cash back on paid orders", () => {
  it("credits the item subtotal after discounts x the tier rate, shipping excluded", async () => {
    // $100 items, $10 discount -> band $90 (1.5%), basis $90.00 -> $1.35
    const { run, balance, service } = setup({ items: 100, discount: 10 })
    const result = await run()
    expect(result.outcome).toBe("created")
    expect(balance()).toBe(135)
    expect(service.earnings[0]).toMatchObject({ basis_cents: 9000, earned_cents: 135, status: "available", applied_cents: 135 })
    expect(service.ledger).toHaveLength(1)
    expect(service.ledger[0]).toMatchObject({ reason: "earned", delta_credit_cents: 135, idempotency_key: "earn:order_1:1" })
  })

  it("uses the tier for the order size (old app: 1.5 / 2 / 3 / 5 percent)", async () => {
    for (const [items, expected] of [[50, 75], [99, 198], [149, 447], [249, 1245]] as const) {
      const { run, balance } = setup({ items, shipping: 0 })
      await run()
      expect(balance()).toBe(expected)
    }
  })

  it("is idempotent: reconciling again, or twice at once, credits once", async () => {
    const { run, balance, service } = setup()
    await run()
    await run()
    await Promise.all([run(), run(), run()])
    expect(balance()).toBe(200) // $100 items = the $99 band, 2%
    expect(service.ledger).toHaveLength(1)
    expect(service.earnings).toHaveLength(1)
  })

  it("does not earn on the part paid with store credit", async () => {
    // $100 items, $40 credit: basis $60 -> 2% of 60 = $1.20 (the band is still picked on the $100)
    const { run, balance, service } = setup({ items: 100, credit: 40 })
    await run()
    expect(service.earnings[0].basis_cents).toBe(6000)
    expect(balance()).toBe(120)
  })

  it.each([
    ["unpaid (Cash App before Mark paid)", { captured: 0 }],
    ["part paid", { captured: 50 }],
    ["cancelled", { status: "canceled" }],
    ["an imported legacy order", { legacy: true }],
    ["a guest order", { customer_id: null }],
  ] as const)("earns nothing for %s", async (_name, opts) => {
    const { run, service } = setup(opts as never)
    const result = await run()
    expect(result.outcome).toBe("skipped")
    expect(service.earnings).toHaveLength(0)
    expect(service.ledger).toHaveLength(0)
  })

  it("earns nothing while the programme is off", async () => {
    const { run, service } = setup({}, { program_enabled: false })
    expect(await run()).toEqual({ outcome: "skipped", reason: "program_off" })
    expect(service.ledger).toHaveLength(0)
  })

  it("earns nothing on an order paid before the programme was switched on", async () => {
    const { run, service } = setup({ capturedAt: "2026-10-10T10:00:00Z" }, { program_enabled_since: "2026-10-11T00:00:00Z" })
    expect(await run()).toEqual({ outcome: "skipped", reason: "paid_before_programme" })
    expect(service.ledger).toHaveLength(0)
  })
})

describe("review regressions", () => {
  it("keeps half the reward when half the items and all shipping are refunded", async () => {
    const { run, balance, orders, service } = setup({ items: 100, credit: 40, shipping: 12.99 })
    await run()
    expect(balance()).toBe(120)
    const originalEntry = { ...service.ledger[0] }
    orders.order_1.items = [{ unit_price: 50, detail: { quantity: 2, return_received_quantity: 1 } }]
    recordMatchingReturn(orders.order_1, 5000)
    orders.order_1.payment_collections[0].payments[0].refunds = [{ id: "mixed_refund", amount: 62.99,
      metadata: { rewards_allocation: { items_cents: 5000, shipping_cents: 1299, tax_cents: 0, return_links: [{ return_item_id: "return_line", amount_cents: 5000 }] } } }]
    orders.order_1.payment_collections[0].refunded_amount = 62.99
    await run()
    await run()
    expect(balance()).toBe(60)
    expect(service.earnings[0]).toMatchObject({ target_cents: 60, applied_cents: 60, status: "available" })
    expect(service.ledger).toHaveLength(2)
    expect(service.ledger[0]).toEqual(originalEntry)
    expect(service.ledger[1]).toMatchObject({ reason: "earn_reversed", delta_credit_cents: -60 })
  })

  it.each(["pending", "available", "spent"])("fully reverses a cash-only refund while the earning is %s", async (state) => {
    const { run, balance, orders, service } = setup(
      { items: 100, credit: 40, shipping: 0 },
      { hold_days: state === "pending" ? 7 : 0 }
    )
    await run()
    expect(service.earnings[0].earned_cents).toBe(120)
    if (state === "spent") {
      await service.adjust({
        account_id: service.accounts[0].id,
        delta_credit_cents: -120,
        reason: "redeemed",
        idempotency_key: "redeem:another-order",
      })
    }
    const originalEntries = service.ledger.map((entry) => ({ ...entry }))
    orders.order_1.payment_collections[0].refunded_amount = 60
    await run()
    await run("order_1", new Date("2026-10-20T12:00:00Z"))
    expect(balance()).toBe(0)
    expect(service.earnings[0]).toMatchObject({ target_cents: 0, applied_cents: 0, status: "reversed" })
    expect(service.accounts[0].clawback_cents).toBe(state === "spent" ? 120 : 0)
    expect(service.ledger.slice(0, originalEntries.length)).toEqual(originalEntries)
    if (state === "pending") {
      expect(service.ledger).toHaveLength(0)
    } else {
      expect(service.ledger).toHaveLength(originalEntries.length + 1)
      expect(service.ledger[service.ledger.length - 1]).toMatchObject({
        reason: "earn_reversed",
        delta_credit_cents: state === "spent" ? 0 : -120,
        delta_clawback_cents: state === "spent" ? 120 : 0,
        idempotency_key: "earn:order_1:2",
      })
    }
  })

  it("does not earn for a guest customer record with an ID", async () => {
    const { run, service, orders } = setup()
    orders.order_1.customer = { id: "cus_1", has_account: false }
    expect(await run()).toEqual({ outcome: "skipped", reason: "guest_order" })
    expect(service.earnings).toHaveLength(0)
    expect(service.accounts).toHaveLength(0)
  })

  it("reverses half the reward for half the items on a credit-paid order", async () => {
    const { run, balance, orders } = setup({ items: 100, credit: 40, shipping: 0 })
    await run()
    orders.order_1.items = [{ unit_price: 50, detail: { quantity: 2, return_received_quantity: 1 } }]
    orders.order_1.payment_collections[0].refunded_amount = 50
    itemRefund(orders.order_1, 5000, orders.order_1.items.length > 0)
    await run()
    expect(balance()).toBe(60)
  })
})

describe("hold period: pending, then spendable", () => {
  it("keeps the credit pending (no ledger movement) until the hold ends", async () => {
    const { run, balance, service } = setup({ capturedAt: "2026-10-11T10:05:00Z" }, { hold_days: 7 })
    await run()
    expect(balance()).toBe(0)
    expect(service.ledger).toHaveLength(0)
    expect(service.earnings[0]).toMatchObject({ status: "pending", target_cents: 200, applied_cents: 0 })

    await run("order_1", new Date("2026-10-18T10:04:00Z"))
    expect(balance()).toBe(0)
    await run("order_1", new Date("2026-10-18T10:06:00Z"))
    expect(balance()).toBe(200)
    expect(service.earnings[0].status).toBe("available")
  })

  it("a refund during the hold lowers what is released", async () => {
    const { run, balance, orders } = setup({ items: 100, shipping: 0, capturedAt: "2026-10-11T10:05:00Z" }, { hold_days: 7 })
    await run()
    orders.order_1.payment_collections[0].refunded_amount = 50 // half the items
    itemRefund(orders.order_1, 5000)
    await run("order_1", new Date("2026-10-12T10:00:00Z"))
    await run("order_1", new Date("2026-10-19T10:00:00Z"))
    expect(balance()).toBe(100)
  })
})

describe("refunds and cancellation reverse cash back", () => {
  it("a refund of half the item value takes back half", async () => {
    const { run, balance, orders, service } = setup({ items: 100, shipping: 0 })
    await run()
    orders.order_1.payment_collections[0].refunded_amount = 50
    itemRefund(orders.order_1, 5000, orders.order_1.items.length > 0)
    await run()
    expect(balance()).toBe(100)
    expect(service.ledger.map((e) => e.delta_credit_cents)).toEqual([200, -100])
    expect(service.ledger[1].idempotency_key).toBe("earn:order_1:2")
    // And again: nothing more.
    await run()
    expect(service.ledger).toHaveLength(2)
  })

  it("a shipping-only refund changes nothing", async () => {
    const { run, balance, orders } = setup({ items: 100, shipping: 12.99 })
    await run()
    orders.order_1.payment_collections[0].payments[0].refunds = [{ id: "shipping_refund", amount: 12.99,
      metadata: { rewards_allocation: { items_cents: 0, shipping_cents: 1299, tax_cents: 0, return_links: [] } } }]
    orders.order_1.payment_collections[0].refunded_amount = 12.99
    await run()
    expect(balance()).toBe(200)
  })

  it("refunding all the item money reverses it all and marks the earning reversed", async () => {
    const { run, balance, orders, service } = setup({ items: 100, shipping: 0 })
    await run()
    orders.order_1.payment_collections[0].refunded_amount = 100
    await run()
    expect(balance()).toBe(0)
    expect(service.earnings[0].status).toBe("reversed")
  })

  it("cancelling a paid order reverses what was credited", async () => {
    const { run, balance, orders, service } = setup()
    await run()
    orders.order_1.status = "canceled"
    await run()
    expect(balance()).toBe(0)
    expect(service.earnings[0]).toMatchObject({ status: "reversed", applied_cents: 0, target_cents: 0 })
    await run()
    expect(service.ledger).toHaveLength(2)
  })

  it("never drives the balance negative: credit already spent becomes a clawback that later earnings repay", async () => {
    const { run, balance, orders, service } = setup({ items: 100, shipping: 0 })
    await run() // +200
    // The customer spends it all elsewhere.
    service.accounts[0].store_credit_cents = 0
    orders.order_1.payment_collections[0].refunded_amount = 100
    await run()
    expect(balance()).toBe(0)
    expect(service.accounts[0].clawback_cents).toBe(200)
    expect(service.ledger[1]).toMatchObject({ delta_credit_cents: 0, delta_clawback_cents: 200 })

    // A later paid order earns 3% of 200 = $6.00: $2.00 repays the clawback, $4.00 reaches the balance.
    orders.order_2 = makeOrder({ id: "order_2", items: 200, shipping: 0, displayId: 102 })
    const { scope } = makeScope(service, orders)
    await reconcileOrderRewards(scope as never, "order_2", NOW)
    expect(service.accounts[0].clawback_cents).toBe(0)
    expect(service.accounts[0].store_credit_cents).toBe(400)
  })
})

describe("hourly batch", () => {
  it("picks up a paid order whose event was missed, once", async () => {
    const { scope, service, orders } = setup()
    orders.order_1 = makeOrder({ createdAt: "2026-10-11T10:00:00Z" })
    const first = await reconcileRewardsBatch(scope as never, NOW)
    expect(first.created).toBe(1)
    const second = await reconcileRewardsBatch(scope as never, NOW)
    expect(second.created).toBe(0)
    expect(service.ledger).toHaveLength(1)
  })

  it("releases pending credit whose hold has ended", async () => {
    const { scope, service, run } = setup({ capturedAt: "2026-10-01T10:00:00Z", createdAt: "2026-10-01T09:00:00Z" }, { hold_days: 3, program_enabled_since: "2026-09-01T00:00:00Z" })
    await run("order_1", new Date("2026-10-02T10:00:00Z"))
    expect(service.ledger).toHaveLength(0)
    const result = await reconcileRewardsBatch(scope as never, NOW)
    expect(result.changed).toBe(1)
    expect(service.accounts[0].store_credit_cents).toBe(200)
  })
})


describe("allocated refund sequences", () => {
  it.each(["available", "spent", "pending"].flatMap((state) => [true, false].map((recorded) => [state, recorded] as const)))("reconciles allocated refund sequences while %s, recorded returns: %s", async (state, recorded) => {
    const { run, service, orders, balance } = setup({ items: 100, credit: 40, shipping: 12.99 }, { hold_days: state === "pending" ? 7 : 0 })
    const order = orders.order_1
    order.tax_total = 10
    order.total = 82.99
    order.payment_collections[0].captured_amount = 82.99
    await run()
    if (state === "spent") await service.adjust({ account_id: service.accounts[0].id, delta_credit_cents: -120, reason: "redeemed" })
    const refunds: any[] = []
    order.payment_collections[0].payments[0].refunds = refunds
    const steps = [
      { items: 2500, shipping: 0, tax: 0, returned: 2500, target: 90 },
      { items: 2500, shipping: 0, tax: 0, returned: 2500, target: 60 },
      { items: 0, shipping: 1299, tax: 1000, returned: 5000, target: 60 },
      { items: 1000, shipping: 0, tax: 0, returned: 5000, target: 0 },
    ]
    for (const [index, step] of steps.entries()) {
      const cents = step.items + step.shipping + step.tax
      refunds.push({ id: `refund_${index}`, amount: cents / 100, metadata: {
        rewards_allocation: { items_cents: step.items, shipping_cents: step.shipping, tax_cents: step.tax, return_links: recorded && index < 2 ? [{ return_item_id: `return_line_${index}`, amount_cents: step.items }] : [] },
      } })
      order.payment_collections[0].refunded_amount = refunds.reduce((sum, refund) => sum + Math.round(refund.amount * 100), 0) / 100
      order.items = [{ id: "item_fixture", unit_price: 25, detail: { quantity: 4, return_received_quantity: recorded ? step.returned / 2500 : 0 } }]
      order.returns = recorded ? [{ id: "return_fixture", items: [0, 1].map((n) => ({ id: `return_line_${n}`, item_id: "item_fixture", quantity: 1, received_quantity: step.returned >= (n + 1) * 2500 ? 1 : 0 })) }] : []
      await run()
      const length = service.ledger.length
      await run()
      expect(service.ledger).toHaveLength(length)
      expect(service.earnings[0].target_cents).toBe(step.target)
      expect(balance()).toBe(state === "available" ? step.target : 0)
      expect(service.accounts[0].clawback_cents).toBe(state === "spent" ? 120 - step.target : 0)
      expect(service.ledger.reduce((sum, entry) => sum + entry.delta_credit_cents, 0)).toBe(balance())
      expect(service.ledger.reduce((sum, entry) => sum + entry.delta_clawback_cents, 0)).toBe(service.accounts[0].clawback_cents)
    }
    if (state === "available") expect(service.ledger.map((entry) => entry.delta_credit_cents)).toEqual([120, -30, -30, -60])
  })
})


it.each(["off", "guest", "legacy"])("skips an ineligible %s order before reading ambiguous historic refunds", async (kind) => {
  const { run, orders, service } = setup(kind === "legacy" ? { legacy: true } : {}, { program_enabled: kind !== "off" })
  orders.order_1.payment_collections[0].refunded_amount = 25
  if (kind === "guest") orders.order_1.customer.has_account = false
  expect(await run()).toEqual({ outcome: "skipped", reason: kind === "off" ? "program_off" : kind === "guest" ? "guest_order" : "legacy_order" })
  expect(service.ledger).toHaveLength(0)
})


it("keeps the original refund denominator as Medusa reduces current item totals after returns", async () => {
  const { run, orders, balance } = setup({ items: 100, credit: 40, shipping: 12.99 })
  await run()
  const order = orders.order_1
  order.item_subtotal = 50
  order.items = [{ unit_price: 50, is_tax_inclusive: false, tax_lines: [], adjustments: [], detail: { quantity: 2, return_received_quantity: 1 } }]
  order.payment_collections[0].refunded_amount = 50
  recordMatchingReturn(order, 5000)
  order.payment_collections[0].payments[0].refunds = [{ id: "return_refund", amount: 50, metadata: { rewards_allocation: { items_cents: 5000, shipping_cents: 0, tax_cents: 0, return_links: [{ return_item_id: "return_line", amount_cents: 5000 }] } } }]
  await run()
  expect(balance()).toBe(60)
})


it("skips pre-programme payments before reading ambiguous historical refunds", async () => {
  const { run, service } = setup({ items: 100, shipping: 12.99, refunded: 25, capturedAt: "2026-10-10T10:00:00Z" }, { program_enabled_since: "2026-10-11T00:00:00Z" })
  expect(await run()).toEqual({ outcome: "skipped", reason: "paid_before_programme" })
  expect(service.ledger).toHaveLength(0)
})


it("repairs an older missing Cash App earning behind 500 reconciled newer orders, idempotently", async () => {
  const { scope, orders, service } = setup({}, { program_enabled_since: "2026-09-01T00:00:00Z" })
  orders.order_1 = makeOrder({ createdAt: "2026-10-01T10:00:00Z" })
  for (let i = 0; i < 500; i++) {
    const id = `newer_${i}`
    orders[id] = makeOrder({ id, createdAt: "2026-10-10T10:00:00Z" })
    await reconcileOrderRewards(scope as never, id, NOW)
  }
  expect(service.earnings).toHaveLength(500)
  expect(await reconcileRewardsBatch(scope as never, NOW)).toMatchObject({ checked: 501, created: 1, errors: 0 })
  expect(await reconcileRewardsBatch(scope as never, NOW)).toMatchObject({ created: 0, errors: 0 })
  expect(service.earnings).toHaveLength(501)
  expect(service.ledger).toHaveLength(501)
})


it("recovers capture after activation on an order placed while rewards were off", async () => {
  const { scope, service } = setup({ createdAt: "2026-09-01T10:00:00Z", capturedAt: "2026-10-11T10:05:00Z" },
    { program_enabled_since: "2026-10-11T00:00:00Z" })
  expect(await reconcileRewardsBatch(scope as never, NOW)).toMatchObject({ created: 1, errors: 0 })
  expect(await reconcileRewardsBatch(scope as never, NOW)).toMatchObject({ created: 0, errors: 0 })
  expect(service.ledger).toHaveLength(1)
})

it("does not recover payments captured before activation even on a recently updated order", async () => {
  const { scope, service } = setup({ createdAt: "2026-09-01T10:00:00Z", capturedAt: "2026-10-10T10:05:00Z" },
    { program_enabled_since: "2026-10-11T00:00:00Z" })
  expect(await reconcileRewardsBatch(scope as never, NOW)).toMatchObject({ created: 0, errors: 0 })
  expect(service.ledger).toHaveLength(0)
})

it("keeps ordinary cash back for a transferred guest order as before: only friend rewards look at the cart owner", async () => {
  const { orders, run, service } = setup()
  orders.order_1.cart.customer_id = "guest"
  expect((await run()).outcome).not.toBe("skipped")
  expect(service.earnings).toHaveLength(1)
})
