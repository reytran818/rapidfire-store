import { recordPayout } from "../../../lib/affiliate/payouts"
import { createReferralForOrder, reconcileReferral } from "../../../lib/affiliate/referrals"
import { totalsOf } from "../../../lib/affiliate/views"
import { toCents } from "../lib/money"
import { FakeAffiliateService, fakeScope, makeOrder, paid } from "./fakes"

async function approvedReferral() {
  const service = new FakeAffiliateService()
  service.settings.hold_days = 0
  const { affiliate, code } = service.seedAffiliate()
  const order = paid(makeOrder(), "2026-09-01T00:00:00Z")
  service.attributions.create({ cart_id: "cart_1", code_id: code.id, code_key: "spring", source: "link", first_seen_at: new Date("2026-09-01"), last_seen_at: new Date("2026-09-30") })
  const scope = fakeScope(service, { order_1: order })
  await createReferralForOrder(scope, "order_1")
  return { service, affiliate, order, scope, referral: service.referrals.rows[0] }
}

const base = { method: "Cash App", paidOn: new Date("2026-10-10"), createdBy: "user_1", reference: "TXN" }

describe("recording a payout", () => {
  it("marks the selected approved commissions paid and appends one negative ledger row", async () => {
    const { service, affiliate, scope, referral } = await approvedReferral()
    expect(referral.status).toBe("approved")
    const payout = await recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [referral.id], amount: 10 })
    expect(payout.amount).toBe(10)
    expect(referral).toMatchObject({ status: "paid", payout_id: payout.id, paid_out_amount: 10 })
    const payoutRow = service.ledger.rows.find((r) => r.kind === "payout")
    expect(payoutRow).toMatchObject({ amount: -10, payout_id: payout.id })
    expect(payoutRow?.idempotency_key).toMatch(/^payout:[a-f0-9]{64}$/)
    const total = service.ledger.rows.reduce((s, r) => s + toCents(r.amount), 0)
    expect(total).toBe(0)
  })

  it("refuses an amount that is not the sum of the selection", async () => {
    const { affiliate, scope, referral } = await approvedReferral()
    await expect(recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [referral.id], amount: 9.99 })).rejects.toThrow(/must equal/)
    expect(referral.status).toBe("approved")
  })

  it("replays the same selection without paying it twice", async () => {
    const { affiliate, scope, referral } = await approvedReferral()
    await recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [referral.id] })
    await expect(recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [referral.id] })).resolves.toMatchObject({ referral_count: 1 })
  })

  it("refuses a commission that was cancelled since it was approved (the refund landed first)", async () => {
    const { affiliate, order, scope, referral } = await approvedReferral()
    order.status = "canceled"
    await expect(recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [referral.id], amount: 10 })).rejects.toThrow(/approved/)
  })

  it("refuses another affiliate's commission and an empty selection", async () => {
    const { service, scope, referral } = await approvedReferral()
    const other = service.seedAffiliate({ name: "Other" }, { code: "Other1", code_key: "other1" })
    await expect(recordPayout(scope, { ...base, affiliateId: other.affiliate.id, referralIds: [referral.id] })).rejects.toThrow(/does not belong/)
    await expect(recordPayout(scope, { ...base, affiliateId: other.affiliate.id, referralIds: [] })).rejects.toThrow(/at least one/)
  })
})

describe("balances", () => {
  it("splits pending / approved / paid and shows a clawback for a reduced paid commission", () => {
    const rows = [
      { id: "1", affiliate_id: "a", status: "pending", commission_amount: 3.5, accrued_amount: 3.5, currency_code: "usd" },
      { id: "2", affiliate_id: "a", status: "approved", commission_amount: 7, accrued_amount: 7, currency_code: "usd" },
      { id: "3", affiliate_id: "a", status: "paid", commission_amount: 6, paid_out_amount: 10, accrued_amount: 10, currency_code: "usd" },
      { id: "4", affiliate_id: "a", status: "rejected", commission_amount: 0, accrued_amount: 0, currency_code: "usd" },
      { id: "5", affiliate_id: "a", status: "reversed", commission_amount: 0, accrued_amount: 4, currency_code: "usd" },
    ]
    expect(totalsOf(rows)).toMatchObject({ pending: 3.5, approved: 7, paid: 10, clawback: 4, balance: 6.5, referral_count: 4 })
  })
})

/** Two referrals of one affiliate: order_1 already paid out then refunded (a clawback), order_2 approved and payable. */
async function clawbackSetup(refundOfOrder1 = 50, reconcileFirst = true) {
  const service = new FakeAffiliateService()
  service.settings.hold_days = 0
  const { affiliate, code } = service.seedAffiliate()
  const orders: Record<string, any> = {
    order_1: paid(makeOrder({ id: "order_1", cart: { id: "cart_1" }, display_id: 1 }), "2026-09-01T00:00:00Z"),
    order_2: paid(makeOrder({ id: "order_2", cart: { id: "cart_2" }, display_id: 2 }), "2026-09-02T00:00:00Z"),
  }
  for (const cart_id of ["cart_1", "cart_2"]) {
    service.attributions.create({ cart_id, code_id: code.id, code_key: "spring", source: "link", first_seen_at: new Date("2026-09-01"), last_seen_at: new Date("2026-09-30") })
  }
  const scope = fakeScope(service, orders, {}, {}, { locking: true })
  await createReferralForOrder(scope, "order_1")
  await recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [service.referrals.rows[0].id], amount: 10 })
  paid(orders.order_1, "2026-09-01T00:00:00Z", refundOfOrder1) // refund after the payout
  await createReferralForOrder(scope, "order_2")
  if (reconcileFirst) await reconcileReferral(scope, service.referrals.rows[0].id)
  return { service, affiliate, orders, scope, paidRef: service.referrals.rows[0], payable: service.referrals.rows[1] }
}

describe("clawback netting", () => {
  it("shows the clawback after a refund of a paid-out commission", async () => {
    const { service, paidRef } = await clawbackSetup()
    expect(paidRef).toMatchObject({ status: "paid", paid_out_amount: 10 })
    expect(toCents(paidRef.commission_amount)).toBe(500)
    expect(totalsOf(service.referrals.rows as never)).toMatchObject({ approved: 10, paid: 10, clawback: 5, balance: 5 })
  })

  it("nets the clawback off the next payout: sent = selected - clawback, one settling ledger row", async () => {
    const { service, affiliate, scope, paidRef, payable } = await clawbackSetup()
    await expect(recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [payable.id], amount: 10 })).rejects.toThrow(/minus the clawback/)
    const payout = await recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [payable.id], amount: 5 })
    expect(payout).toMatchObject({ amount: 5, clawback_netted: 5 })
    expect(payable.status).toBe("paid")
    expect(toCents(paidRef.clawback_settled_amount)).toBe(500)
    const settle = service.ledger.rows.find((r) => r.idempotency_key === `clawback:${payout.id}`)
    expect(settle).toMatchObject({ kind: "adjustment", amount: 5, payout_id: payout.id })
    // Nothing is owed any more, and the ledger agrees with the balances.
    const totals = totalsOf(service.referrals.rows as never)
    expect(totals).toMatchObject({ clawback: 0, balance: 0, approved: 0 })
    expect(service.ledger.rows.reduce((sum, r) => sum + toCents(r.amount), 0)).toBe(0)
    // Cash sent: 10 for order 1, then 5 (order 2's 10 minus the 5 clawed back) = 15.
    expect(totals.paid).toBe(15)
  })

  it("does not net the same clawback twice", async () => {
    const { service, affiliate, orders, scope, payable } = await clawbackSetup()
    await recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [payable.id], amount: 5 })
    orders.order_3 = paid(makeOrder({ id: "order_3", cart: { id: "cart_3" }, display_id: 3 }), "2026-09-03T00:00:00Z")
    service.attributions.create({ cart_id: "cart_3", code_id: service.codes.rows[0].id, code_key: "spring", source: "link", first_seen_at: new Date("2026-09-01"), last_seen_at: new Date("2026-09-30") })
    await createReferralForOrder(scope, "order_3")
    const third = service.referrals.rows[2]
    const payout = await recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [third.id], amount: 10 })
    expect(payout).toMatchObject({ amount: 10, clawback_netted: 0 })
    expect(service.payouts.rows.reduce((sum, p) => sum + toCents(p.clawback_netted), 0)).toBe(500)
  })

  it("pays only what is left after a large clawback", async () => {
    const { affiliate, scope, payable } = await clawbackSetup(95) // a $95 refund of the first order: clawback 9.50
    expect(toCents(payable.commission_amount)).toBe(1000)
    // selection 10.00 - clawback 9.50 = 0.50 is payable; a clawback larger than the selection is refused
    const out = await recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [payable.id], amount: 0.5 })
    expect(out.amount).toBe(0.5)
  })

  it("refuses when the clawback is at least the selection", async () => {
    const { service, affiliate, scope, payable } = await clawbackSetup(100)
    // order 1 fully refunded: clawback 10.00; shrink the payable commission to 8.00 by a smaller order
    payable.commission_amount = 8
    payable.accrued_amount = 8
    service.ledger.rows.length = 0
    await expect(recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [payable.id] })).rejects.toThrow(/at least the selected/)
  })
})

describe("payout vs refund race", () => {
  it("a refund reconcile racing a payout never leaves a referral with a payout as reversed", async () => {
    for (const refundFirst of [true, false]) {
      const { service, affiliate, orders, scope, payable } = await clawbackSetup(0)
      orders.order_2.status = "canceled"
      const payout = recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [payable.id] }).catch(() => null)
      const reconcileIt = reconcileReferral(scope, payable.id)
      if (refundFirst) await reconcileIt
      await Promise.all([payout, reconcileIt])
      await reconcileReferral(scope, payable.id)
      if (payable.payout_id) {
        expect(payable.status).toBe("paid")
      } else {
        expect(payable.status).toBe("reversed")
      }
      // The ledger always agrees with the commission and the payouts.
      const total = service.ledger.rows.reduce((sum, r) => sum + toCents(r.amount), 0)
      expect(total).toBe(totalsOf(service.referrals.rows as never).balance * 100)
    }
  })
})


it("nets a paid referral refund even when its subscriber has not reconciled yet", async () => {
  const { affiliate, scope, paidRef, payable } = await clawbackSetup(50, false)
  expect(paidRef.commission_amount).toBe(10)
  const payout = await recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [payable.id], amount: 5 })
  expect(payout).toMatchObject({ amount: 5, clawback_netted: 5 })
  expect(paidRef.clawback_settled_amount).toBe(5)
})

it("rolls back payout and debit if marking a referral paid fails, then retries once", async () => {
  const { service, affiliate, scope, referral } = await approvedReferral()
  const original = service.updateAffiliateReferrals
  service.updateAffiliateReferrals = async (patch) => {
    if (patch.payout_id) throw new Error("referral write failed")
    return original(patch)
  }
  const input = { ...base, affiliateId: affiliate.id, referralIds: [referral.id], amount: 10 }
  await expect(recordPayout(scope, input)).rejects.toThrow("referral write failed")
  expect(service.payouts.rows).toHaveLength(0)
  expect(service.ledger.rows.filter((row) => row.kind === "payout")).toHaveLength(0)
  service.updateAffiliateReferrals = original
  const first = await recordPayout(scope, input)
  const replay = await recordPayout(scope, input)
  expect(replay.id).toBe(first.id)
  expect(service.payouts.rows).toHaveLength(1)
  expect(service.ledger.rows.filter((row) => row.kind === "payout")).toHaveLength(1)
})

it("records one payout for concurrent requests without a process-local locking module", async () => {
  const { service, affiliate, scope, referral } = await approvedReferral()
  const input = { ...base, affiliateId: affiliate.id, referralIds: [referral.id], amount: 10 }
  const results = await Promise.all([recordPayout(scope, input), recordPayout(scope, input)])
  expect(results[0].id).toBe(results[1].id)
  expect(service.payouts.rows).toHaveLength(1)
})

it("takes the existing data writer boundary before the affiliate database transaction", async () => {
  const { service, affiliate, scope, referral } = await approvedReferral()
  let writerHeld = false
  const transaction = service.withFinancialTransaction
  service.withFinancialTransaction = async (id, run) => {
    expect(writerHeld).toBe(true)
    return transaction(id, run)
  }
  const resolve = scope.resolve
  scope.resolve = ((key: string) => key === "locking" ? {
    execute: async (lock: string, run: () => Promise<unknown>) => {
      expect(lock).toBe("data-requests")
      writerHeld = true
      try { return await run() } finally { writerHeld = false }
    },
  } : resolve(key)) as typeof scope.resolve
  await recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [referral.id], amount: 10 })
})


it("nets an unreconciled clawback beyond the first page of paid referrals", async () => {
  const { service, affiliate, orders, scope, paidRef, payable } = await clawbackSetup(50, false)
  const earlier = Array.from({ length: 200 }, (_, i) => {
    const orderId = `order_earlier_${i}`
    orders[orderId] = paid(makeOrder({ id: orderId }), "2026-09-01T00:00:00Z")
    return { ...paidRef, id: `ref_earlier_${i}`, order_id: orderId, clawback_settled_amount: 0 }
  })
  service.referrals.rows.unshift(...earlier)
  const payout = await recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [payable.id], amount: 5 })
  expect(payout).toMatchObject({ amount: 5, clawback_netted: 5 })
  expect(paidRef.clawback_settled_amount).toBe(5)
  expect(earlier.every((row) => !row.clawback_settled_amount)).toBe(true)
})

it("uses the same payout key for duplicate selections and refuses overlapping paid selections", async () => {
  const { affiliate, scope, paidRef, payable, service } = await clawbackSetup(0)
  // Replaying an already-paid selection cannot be turned into a fresh transfer by duplicating its id.
  const first = await recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [payable.id, payable.id], amount: 10 })
  const replay = await recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [payable.id], amount: 10 })
  expect(replay.id).toBe(first.id)
  await expect(recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [paidRef.id, payable.id] })).rejects.toThrow(/approved/)
  expect(service.payouts.rows).toHaveLength(2)
})


it.each([false, true])("nets allocated item loss before payout, linked return: %s", async (linked) => {
  const { service, affiliate, scope, orders, paidRef, payable } = await clawbackSetup(25, false)
  const order = orders.order_1
  order.items = [{ id: "item_fixture", unit_price: 25, is_tax_inclusive: false,
    detail: { quantity: 4, return_received_quantity: 1 } }]
  order.item_subtotal = 75
  order.total = 87.99
  order.returns = [{ id: "return_fixture", items: [{ id: "return_line", item_id: "item_fixture", quantity: 1, received_quantity: 1 }] }]
  order.payment_collections[0].payments[0].refunds[0].metadata.rewards_allocation.return_links =
    linked ? [{ return_item_id: "return_line", amount_cents: 2500 }] : []
  const net = linked ? 7.50 : 5
  const input = { ...base, affiliateId: affiliate.id, referralIds: [payable.id], amount: net }
  const payout = await recordPayout(scope, input)
  expect(payout).toMatchObject({ amount: net, clawback_netted: 10 - net })
  expect(paidRef.clawback_settled_amount).toBe(10 - net)
  const ledgerCount = service.ledger.rows.length
  expect((await recordPayout(scope, input)).id).toBe(payout.id)
  expect(service.ledger.rows).toHaveLength(ledgerCount)
})

it("refuses payout while a paid referral has an ambiguous partial refund", async () => {
  const { service, affiliate, scope, orders, payable } = await clawbackSetup(5, false)
  delete orders.order_1.payment_collections[0].payments[0].refunds[0].metadata
  const payoutCount = service.payouts.rows.length
  const ledgerCount = service.ledger.rows.length
  await expect(recordPayout(scope, { ...base, affiliateId: affiliate.id, referralIds: [payable.id], amount: 10 }))
    .rejects.toThrow(/allocation/i)
  expect(service.payouts.rows).toHaveLength(payoutCount)
  expect(service.ledger.rows).toHaveLength(ledgerCount)
})
