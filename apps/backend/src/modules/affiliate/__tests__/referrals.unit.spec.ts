import { createReferralForOrder, reconcileReferral, recoverMissingReferrals, withholdReferral } from "../../../lib/affiliate/referrals"
import { recordCartAttribution } from "../../../lib/affiliate/cart-attribution"
import { toCents } from "../lib/money"
import { FakeAffiliateService, fakeScope, makeOrder, paid } from "./fakes"

const NOW = new Date("2026-10-01T12:30:00Z")

function setup(orderOver: Record<string, unknown> = {}, seedOver: Record<string, unknown> = {}) {
  const service = new FakeAffiliateService()
  const { affiliate, code } = service.seedAffiliate(seedOver)
  const order = makeOrder(orderOver)
  service.attributions.create({
    cart_id: "cart_1",
    code_id: code.id,
    code_key: code.code_key,
    source: "link",
    first_seen_at: new Date("2026-09-25T00:00:00Z"),
    last_seen_at: new Date("2026-09-25T00:00:00Z"),
  })
  const scope = fakeScope(service, { [order.id]: order }, {}, { cus_aff: { email: "linked@example.test" } })
  return { service, affiliate, code, order, scope }
}

const ledgerSum = (service: FakeAffiliateService, referralId: string) =>
  service.ledger.rows.filter((r) => r.referral_id === referralId).reduce((s, r) => s + toCents(r.amount), 0)

describe("creating a referral from an order", () => {
  it("records 10% of the item subtotal after discounts, excluding shipping and tax", async () => {
    const { service, scope } = setup({ item_subtotal: 100, discount_subtotal: 20, shipping_total: 12.99, tax_total: 6.4, total: 99.39 })
    const out = await createReferralForOrder(scope, "order_1")
    expect(out.outcome).toBe("created")
    const [ref] = service.referrals.rows
    expect(ref).toMatchObject({ basis_amount: 80, rate_percent: 10, accrued_amount: 8, commission_amount: 8, status: "pending", order_display_id: "1042" })
  })

  it("uses the affiliate's own rate when set and rounds to the cent", async () => {
    const { service, scope } = setup({ item_subtotal: 33.33, total: 46.32 }, { commission_rate_percent: 12.5 })
    await createReferralForOrder(scope, "order_1")
    expect(service.referrals.rows[0]).toMatchObject({ rate_percent: 12.5, accrued_amount: 4.17 })
  })

  it("books a pending ledger accrual that equals the commission", async () => {
    const { service, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    const [ref] = service.referrals.rows
    expect(service.ledger.rows).toHaveLength(1)
    expect(service.ledger.rows[0]).toMatchObject({ kind: "accrual", amount: 10, idempotency_key: `accrual:${ref.id}` })
    expect(ledgerSum(service, ref.id)).toBe(1000)
  })

  it("is idempotent when the event is delivered twice", async () => {
    const { service, scope } = setup()
    const first = await createReferralForOrder(scope, "order_1")
    const second = await createReferralForOrder(scope, "order_1")
    expect(first.outcome).toBe("created")
    expect(second.outcome).toBe("exists")
    expect(service.referrals.rows).toHaveLength(1)
    expect(service.ledger.rows).toHaveLength(1)
  })

  it("survives two concurrent deliveries (unique per order)", async () => {
    const { service, scope } = setup()
    const results = await Promise.all([createReferralForOrder(scope, "order_1"), createReferralForOrder(scope, "order_1")])
    expect(service.referrals.rows).toHaveLength(1)
    expect(results.map((r) => r.outcome).sort()).toEqual(["created", "exists"])
    expect(service.ledger.rows).toHaveLength(1)
  })

  it("creates nothing for a cart with no attribution", async () => {
    const { service, scope } = setup({ cart: { id: "cart_other" } })
    expect(await createReferralForOrder(scope, "order_1")).toEqual({ outcome: "skipped", reason: "no_attribution" })
    expect(service.referrals.rows).toHaveLength(0)
  })

  it("never creates a referral for an imported legacy order", async () => {
    const { service, scope } = setup({ custom_display_id: "1001", metadata: { legacy_order_id: "abc", legacy_order_number: 1001 } })
    expect(await createReferralForOrder(scope, "order_1")).toEqual({ outcome: "skipped", reason: "legacy_order" })
    expect(service.referrals.rows).toHaveLength(0)
  })

  it("a buyer-written legacy_* in cart metadata does not hide a real order", async () => {
    const { service, scope } = setup({ metadata: { legacy_order_id: "x", legacy_order_number: 5 } })
    expect((await createReferralForOrder(scope, "order_1")).outcome).toBe("created")
    expect(service.referrals.rows).toHaveLength(1)
  })

  it("ignores an attribution whose last click is outside the window at order time", async () => {
    const { service, scope } = setup({ created_at: new Date("2026-11-20T00:00:00Z") })
    expect(await createReferralForOrder(scope, "order_1")).toEqual({ outcome: "skipped", reason: "outside_window" })
    expect(service.referrals.rows).toHaveLength(0)
  })

  it("earns nothing when the affiliate or code was paused before the order", async () => {
    const paused = setup({}, { status: "paused" })
    expect((await createReferralForOrder(paused.scope, "order_1")).outcome).toBe("skipped")
    const off = setup()
    off.code.active = false
    expect((await createReferralForOrder(off.scope, "order_1")).outcome).toBe("skipped")
    const pending = setup({}, { status: "pending" })
    expect((await createReferralForOrder(pending.scope, "order_1")).outcome).toBe("skipped")
  })

  it("refuses a self-referral by customer id, recording it as rejected with no commission", async () => {
    const { service, scope } = setup({ customer_id: "cus_aff" }, { customer_id: "cus_aff" })
    await createReferralForOrder(scope, "order_1")
    expect(service.referrals.rows[0]).toMatchObject({ status: "rejected", reason: "self_referral", accrued_amount: 0 })
    expect(service.ledger.rows).toHaveLength(0)
    const out = await reconcileReferral(scope, service.referrals.rows[0].id)
    expect(out?.status).toBe("rejected")
  })

  it("refuses a self-referral by normalised email", async () => {
    const { service, scope } = setup({ email: "B.O.B+shop@gmail.com", customer_id: null }, { email: "bob@gmail.com" })
    await createReferralForOrder(scope, "order_1")
    expect(service.referrals.rows[0]).toMatchObject({ status: "rejected", reason: "self_referral" })
  })

  it("refuses a self-referral by the linked customer's email", async () => {
    const { service, scope } = setup({ email: "linked@example.test", customer_id: null }, { customer_id: "cus_aff" })
    await createReferralForOrder(scope, "order_1")
    expect(service.referrals.rows[0].reason).toBe("self_referral")
  })

  it("rejects an order with nothing to commission on", async () => {
    const { service, scope } = setup({ item_subtotal: 20, discount_subtotal: 20, total: 12.99 })
    await createReferralForOrder(scope, "order_1")
    expect(service.referrals.rows[0]).toMatchObject({ status: "rejected", reason: "no_commission_basis" })
  })
})

describe("following the order", () => {
  it("approves only after the order is paid in full AND the hold period is over", async () => {
    const { service, order, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    const id = service.referrals.rows[0].id
    expect((await reconcileReferral(scope, id, NOW))?.status).toBe("pending")

    paid(order, "2026-09-30T00:00:00Z")
    expect((await reconcileReferral(scope, id, NOW))?.status).toBe("pending") // paid, still in the 30 day hold

    expect((await reconcileReferral(scope, id, new Date("2026-11-01T00:00:00Z")))?.status).toBe("approved")
    expect(service.referrals.rows[0].approved_at).toBeTruthy()
  })

  it("a partial item refund appends one proportional adjustment", async () => {
    const { service, order, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    const id = service.referrals.rows[0].id
    paid(order, "2026-08-01T00:00:00Z", 50) // half of the $100 items
    await reconcileReferral(scope, id, NOW)
    const ref = service.referrals.rows[0]
    expect(toCents(ref.commission_amount)).toBe(500)
    expect(ref.status).toBe("approved")
    expect(service.ledger.rows.map((r) => [r.kind, r.amount])).toEqual([
      ["accrual", 10],
      ["adjustment", -5],
    ])
    expect(ledgerSum(service, id)).toBe(500)
  })

  it("a full item refund without shipping reverses the commission", async () => {
    const { service, order, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    const id = service.referrals.rows[0].id
    paid(order, "2026-08-01T00:00:00Z", 100) // the whole $100 of items, shipping kept
    await reconcileReferral(scope, id, NOW)
    expect(service.referrals.rows[0]).toMatchObject({ status: "reversed", commission_amount: 0 })
    expect(ledgerSum(service, id)).toBe(0)
  })

  it("a shipping-only refund leaves the commission alone", async () => {
    const { service, order, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    const id = service.referrals.rows[0].id
    paid(order, "2026-08-01T00:00:00Z", 12.99, { items_cents: 0, shipping_cents: 1299, tax_cents: 0, return_links: [] })
    await reconcileReferral(scope, id, NOW)
    expect(toCents(service.referrals.rows[0].commission_amount)).toBe(1000)
    expect(service.ledger.rows).toHaveLength(1)
  })

  it("cancellation reverses the whole commission with an adjustment, keeping the accrual row", async () => {
    const { service, order, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    const id = service.referrals.rows[0].id
    paid(order, "2026-08-01T00:00:00Z")
    await reconcileReferral(scope, id, NOW)
    order.status = "canceled"
    await reconcileReferral(scope, id, NOW)
    expect(service.referrals.rows[0]).toMatchObject({ status: "reversed", commission_amount: 0 })
    expect(service.ledger.rows).toHaveLength(2)
    expect(service.ledger.rows[1]).toMatchObject({ kind: "adjustment", amount: -10, reason: "cancellation" })
    expect(ledgerSum(service, id)).toBe(0)
  })

  it("repeating reconcile with nothing new writes nothing (event retries)", async () => {
    const { service, order, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    const id = service.referrals.rows[0].id
    paid(order, "2026-08-01T00:00:00Z", 20)
    const first = await reconcileReferral(scope, id, NOW)
    const rows = service.ledger.rows.length
    const again = await reconcileReferral(scope, id, NOW)
    await reconcileReferral(scope, id, NOW)
    expect(first?.changed).toBe(true)
    expect(again?.changed).toBe(false)
    expect(service.ledger.rows).toHaveLength(rows)
  })

  it("concurrent reconciles of one change write the adjustment once", async () => {
    const { service, order, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    const id = service.referrals.rows[0].id
    order.status = "canceled"
    await Promise.all([reconcileReferral(scope, id, NOW), reconcileReferral(scope, id, NOW), reconcileReferral(scope, id, NOW)])
    await reconcileReferral(scope, id, NOW)
    expect(ledgerSum(service, id)).toBe(0)
    expect(service.ledger.rows.filter((r) => r.kind === "adjustment")).toHaveLength(1)
  })

  it("heals a missing accrual row (a crash between the two writes)", async () => {
    const { service, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    service.ledger.rows.length = 0
    await reconcileReferral(scope, service.referrals.rows[0].id, NOW)
    expect(ledgerSum(service, service.referrals.rows[0].id)).toBe(1000)
  })

  it("a refund after payout leaves the referral paid and shows as a clawback", async () => {
    const { service, order, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    const ref = service.referrals.rows[0]
    paid(order, "2026-08-01T00:00:00Z")
    await reconcileReferral(scope, ref.id, NOW)
    Object.assign(ref, { status: "paid", payout_id: "affpay_x", paid_out_amount: 10 }) // what recordPayout does
    paid(order, "2026-08-01T00:00:00Z", 50)
    await reconcileReferral(scope, ref.id, NOW)
    expect(ref).toMatchObject({ status: "paid", paid_out_amount: 10 })
    expect(toCents(ref.commission_amount)).toBe(500)
  })

  it("never moves a referral that has a payout to reversed, even from a stale 'approved' read", async () => {
    const { service, order, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    const ref = service.referrals.rows[0]
    paid(order, "2026-08-01T00:00:00Z")
    Object.assign(ref, { status: "approved", payout_id: "affpay_x", paid_out_amount: 10 })
    order.status = "canceled"
    await reconcileReferral(scope, ref.id, NOW)
    expect(ref.status).toBe("paid")
    expect(toCents(ref.commission_amount)).toBe(0)
  })
})

describe("recovering referrals the order.placed handler missed", () => {
  it.each([
    { windowDays: 30, clickAge: 20, recoveryDelay: 0, recoveryDays: 14 },
    { windowDays: 30, clickAge: 30, recoveryDelay: 14, recoveryDays: 14 },
    { windowDays: 60, clickAge: 60, recoveryDelay: 7, recoveryDays: 7 },
  ])("recovers a valid $clickAge-day-old click after $recoveryDelay days with a $windowDays-day attribution window", async ({ windowDays, clickAge, recoveryDelay, recoveryDays }) => {
    const { service, code, order } = setup({ created_at: NOW })
    service.settings.attribution_window_days = windowDays
    service.attributions.rows = []
    const scope = fakeScope(service, { [order.id]: order }, { cart_1: { id: "cart_1" } }, {}, { locking: true })
    const clickedAt = new Date(NOW.getTime() - clickAge * 86_400_000)
    expect(await recordCartAttribution(scope, { cartId: "cart_1", code: code.code,
      clickedAt, source: "link", now: NOW })).toMatchObject({ ok: true, action: "insert" })
    expect(service.attributions.rows[0].last_seen_at).toEqual(clickedAt)
    // No referral was inserted by order.placed. Recovery must still find the older click.
    const recoveryAt = new Date(NOW.getTime() + recoveryDelay * 86_400_000)
    expect(await recoverMissingReferrals(scope, recoveryAt, recoveryDays)).toEqual({ checked: 1, recovered: 1 })
    expect(service.referrals.rows).toHaveLength(1)
    expect(service.referrals.rows[0]).toMatchObject({ order_id: order.id, accrued_amount: 10, commission_amount: 10 })
    expect(await recoverMissingReferrals(scope, recoveryAt, recoveryDays)).toEqual({ checked: 0, recovered: 0 })
    expect(service.ledger.rows).toHaveLength(1)
  })

  it("creates the referral for a completed cart with an attribution and no referral, once", async () => {
    const { service, scope } = setup()
    expect(service.referrals.rows).toHaveLength(0)
    const first = await recoverMissingReferrals(scope, NOW)
    expect(first.recovered).toBe(1)
    expect(service.referrals.rows).toHaveLength(1)
    const second = await recoverMissingReferrals(scope, NOW)
    expect(second).toEqual({ checked: 0, recovered: 0 })
    expect(service.referrals.rows).toHaveLength(1)
    expect(service.ledger.rows).toHaveLength(1)
  })

  it("ignores attributions older than the scan window", async () => {
    const { service, scope } = setup()
    service.attributions.rows[0].last_seen_at = new Date("2026-08-01T00:00:00Z")
    expect(await recoverMissingReferrals(scope, NOW)).toEqual({ checked: 0, recovered: 0 })
  })
})

describe("withholding a referral", () => {
  it("reverses a pending commission with a ledger adjustment and keeps the reason", async () => {
    const { service, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    const ref = service.referrals.rows[0]
    await withholdReferral(scope, ref.id, "suspected fraud", "user_1")
    expect(ref).toMatchObject({ status: "rejected", commission_amount: 0, reason: "withheld: suspected fraud" })
    expect(service.ledger.rows[1]).toMatchObject({ kind: "adjustment", amount: -10, created_by: "user_1" })
    expect(ledgerSum(service, ref.id)).toBe(0)
    await withholdReferral(scope, ref.id, "again", "user_1")
    expect(service.ledger.rows).toHaveLength(2)
    expect((await reconcileReferral(scope, ref.id, NOW))?.status).toBe("rejected")
  })

  it("refuses a commission already paid out", async () => {
    const { service, scope } = setup()
    await createReferralForOrder(scope, "order_1")
    Object.assign(service.referrals.rows[0], { status: "paid", payout_id: "affpay_x" })
    await expect(withholdReferral(scope, service.referrals.rows[0].id, "late", null)).rejects.toThrow(/already paid out/)
  })
})


it("keeps item commission when a promotion discounts shipping only", async () => {
  const { service, order, scope } = setup()
  order.item_subtotal = 100
  order.items = [{ discount_subtotal: 0 }]
  order.discount_subtotal = 10
  order.shipping_total = 0
  order.total = 100
  paid(order)
  await createReferralForOrder(scope, order.id)
  expect(service.referrals.rows[0]).toMatchObject({ basis_amount: 100, accrued_amount: 10 })
})

it("reverses the full commission when all discounted tax-inclusive items are received before cash refund", async () => {
  const { service, order, scope } = setup()
  order.items = [{ discount_subtotal: 20, unit_price: 55, is_tax_inclusive: true, tax_lines: [{ rate: 10 }],
    adjustments: [{ amount: 22, is_tax_inclusive: true }], detail: { quantity: 2, return_received_quantity: 0 } }]
  order.item_subtotal = 100
  order.discount_subtotal = 20
  order.total = 100.99
  paid(order)
  await createReferralForOrder(scope, order.id)
  const referral = service.referrals.rows[0]
  expect(referral.accrued_amount).toBe(8)
  order.items[0].detail.return_received_quantity = 1
  order.item_subtotal = 50
  order.items[0].discount_subtotal = 10
  order.total = 56.99
  await reconcileReferral(scope, referral.id)
  expect(referral.commission_amount).toBe(4)
  order.items[0].detail.return_received_quantity = 2
  order.item_subtotal = 0
  order.items[0].discount_subtotal = 0
  order.total = 12.99
  await reconcileReferral(scope, referral.id)
  await reconcileReferral(scope, referral.id)
  expect(referral.commission_amount).toBe(0)
})


it("reverses a full item return before refund while captured shipping remains", async () => {
  const { service, order, scope } = setup()
  order.items = [{ unit_price: 100, is_tax_inclusive: false, discount_subtotal: 0,
    adjustments: [], tax_lines: [], detail: { quantity: 1, return_received_quantity: 0 } }]
  order.item_subtotal = 100
  order.shipping_total = 10
  order.total = 110
  paid(order)
  await createReferralForOrder(scope, order.id)
  const referral = service.referrals.rows[0]
  expect(referral.commission_amount).toBe(10)
  order.items[0].detail.return_received_quantity = 1
  order.item_subtotal = 0
  order.total = 10
  await reconcileReferral(scope, referral.id)
  await reconcileReferral(scope, referral.id)
  expect(referral).toMatchObject({ commission_amount: 0, status: "reversed" })
  expect(service.ledger.rows.filter((row) => row.kind === "adjustment")).toHaveLength(1)
})


it("recovers a missed referral behind 1000 newer attributions that already have referrals", async () => {
  const { service, order, code } = setup()
  const older = service.attributions.rows.pop()!
  for (let i = 0; i < 1000; i++) {
    service.attributions.create({ id: `attribution_${String(i).padStart(4, "0")}`, cart_id: `newer_cart_${i}`,
      last_seen_at: new Date("2026-09-26T00:00:00Z"), code_id: code.id })
    service.referrals.create({ order_id: `newer_order_${i}`, cart_id: `newer_cart_${i}` })
  }
  service.attributions.rows.push(older)
  const list = jest.spyOn(service, "listAffiliateCartAttributions")
  const scope = fakeScope(service, { [order.id]: order })
  expect(await recoverMissingReferrals(scope, NOW)).toEqual({ checked: 1, recovered: 1 })
  expect(list).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ order: { id: "ASC" } }))
  expect(await recoverMissingReferrals(scope, NOW)).toEqual({ checked: 0, recovered: 0 })
  expect(service.ledger.rows).toHaveLength(1)
})


function allocatedRefund(order: any, items: number, shipping: number, links: Array<{ return_item_id: string; amount_cents: number }> = []) {
  const amount = items + shipping
  order.payment_collections[0].refunded_amount = amount / 100
  order.payment_collections[0].payments[0].refunds = [{ id: "refund_fixture", amount: amount / 100,
    metadata: { rewards_allocation: { items_cents: items, shipping_cents: shipping, tax_cents: 0, return_links: links } } }]
}

it.each([
  [100, 2000, 990],
  [500, 0, 950],
  [1000, 0, 900],
])("uses persisted item allocation %i and shipping allocation %i", async (items, shipping, commission) => {
  const { service, order, scope } = setup({ shipping_total: 20, total: 120 })
  paid(order, "2026-08-01T00:00:00Z")
  await createReferralForOrder(scope, order.id)
  const referral = service.referrals.rows[0]
  allocatedRefund(order, items, shipping)
  await reconcileReferral(scope, referral.id, NOW)
  expect(toCents(referral.commission_amount)).toBe(commission)
  const count = service.ledger.rows.length
  await reconcileReferral(scope, referral.id, NOW)
  expect(service.ledger.rows).toHaveLength(count)
})

it("reconciles after two settled sub-cent refunds in one collection", async () => {
  const { service, order, scope } = setup({ shipping_total: 20, total: 120 })
  paid(order, "2026-08-01T00:00:00Z")
  await createReferralForOrder(scope, order.id)
  const referral = service.referrals.rows[0]
  order.payment_collections[0].refunded_amount = 20.008
  order.payment_collections[0].payments[0].refunds = ["refund_a", "refund_b"].map((id) => ({ id, amount: 10.004,
    metadata: { rewards_allocation: { items_cents: 1000, shipping_cents: 0, tax_cents: 0, return_links: [] } } }))
  await reconcileReferral(scope, referral.id, NOW)
  // The collection's 2001 refunded cents are all item money: 10000 - 2001 of the basis keeps 800 of 1000.
  expect(toCents(referral.commission_amount)).toBe(800)
})

it.each([false, true])("counts independent return and refund loss with explicit overlap: %s", async (linked) => {
  const { service, order, scope } = setup({ shipping_total: 10, total: 110 })
  order.items = [{ id: "item_fixture", unit_price: 25, is_tax_inclusive: false, discount_subtotal: 0,
    detail: { quantity: 4, return_received_quantity: 0 } }]
  paid(order, "2026-08-01T00:00:00Z")
  await createReferralForOrder(scope, order.id)
  const referral = service.referrals.rows[0]
  order.items[0].detail.return_received_quantity = 1
  order.item_subtotal = 75
  order.total = 85
  order.returns = [{ id: "return_fixture", items: [{ id: "return_line", item_id: "item_fixture", quantity: 1, received_quantity: 1 }] }]
  allocatedRefund(order, 2500, 0, linked ? [{ return_item_id: "return_line", amount_cents: 2500 }] : [])
  await reconcileReferral(scope, referral.id, NOW)
  expect(toCents(referral.commission_amount)).toBe(linked ? 750 : 500)
})

it("refuses ambiguous partial refunds before changing commission or the ledger", async () => {
  const { service, order, scope } = setup()
  paid(order, "2026-08-01T00:00:00Z")
  await createReferralForOrder(scope, order.id)
  const referral = service.referrals.rows[0]
  allocatedRefund(order, 500, 0)
  delete order.payment_collections[0].payments[0].refunds[0].metadata
  await expect(reconcileReferral(scope, referral.id, NOW)).rejects.toThrow(/allocation/i)
  expect(referral.commission_amount).toBe(10)
  expect(service.ledger.rows).toHaveLength(1)
})

it.each([
  { subtotal: 50.50, refundedItems: 4545, accrued: 505, remaining: 51 },
  { subtotal: 100.50, refundedItems: 9045, accrued: 1005, remaining: 101 },
])("rounds the remaining half-cent commission up to $remaining cents on $subtotal of items", async ({ subtotal, refundedItems, accrued, remaining }) => {
  const { service, order, scope } = setup({ item_subtotal: subtotal, total: subtotal + 12.99 })
  paid(order, "2026-08-01T00:00:00Z")
  await createReferralForOrder(scope, order.id)
  const referral = service.referrals.rows[0]
  expect(toCents(referral.accrued_amount)).toBe(accrued)
  allocatedRefund(order, refundedItems, 0)
  await reconcileReferral(scope, referral.id, NOW)
  expect(toCents(referral.commission_amount)).toBe(remaining)
})
