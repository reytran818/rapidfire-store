import { installErasureWriteGuards } from "../writer-guard"
import { recordKey } from "../erasure-state"
import { createReferralForOrder, reconcileReferral, reconcileOpenReferrals, withholdReferral } from "../../affiliate/referrals"
import { withCartLock } from "../../loyalty/cart-credit"
import { recordPayout } from "../../affiliate/payouts"
import { FakeAffiliateService, fakeScope, makeOrder, paid } from "../../../modules/affiliate/__tests__/fakes"
import { toCents } from "../../../modules/affiliate/lib/money"

const now = new Date("2026-11-15T12:00:00Z")
beforeEach(() => jest.useFakeTimers({ now, doNotFake: ["nextTick", "setImmediate"] }))
afterEach(() => jest.useRealTimers())
async function erasedBuyer() {
  const service = new FakeAffiliateService()
  const { affiliate, code } = service.seedAffiliate({ email: "affiliate@example.com" })
  const order = paid(makeOrder({ email: "buyer@example.com", status: "completed" }))
  service.attributions.create({ cart_id: "cart_1", code_id: code.id, code_key: code.code_key, source: "link", first_seen_at: order.created_at, last_seen_at: order.created_at })
  const base = fakeScope(service, { [order.id]: order }, {}, {}, { locking: true })
  const markers: string[] = []
  const scope = { resolve: (key: string): any => key === "emailLifecycle" ? { listEmailSuppressions: async ({ email }: any) => markers.some((marker) => email.includes(marker)) ? [{ id: "supp_one" }] : [] } : base.resolve(key) }
  installErasureWriteGuards(scope, ["affiliate"])
  await createReferralForOrder(scope, order.id)
  const referral = service.referrals.rows[0]
  // Represents a completed prior erasure, independent of today's delivery-retention gate.
  order.email = null
  order.customer_id = null
  referral.reason = null
  for (const id of [order.id, "cart_1", "cus_buyer", referral.id]) markers.push(recordKey(id))
  return { service, affiliate, order, scope, referral, markers }
}
const commissionLedger = (db: Awaited<ReturnType<typeof erasedBuyer>>) => db.service.ledger.rows.filter((entry) => entry.referral_id === db.referral.id).reduce((sum, entry) => sum + toCents(entry.amount), 0)

describe("financial writes after erasure", () => {
  it("R1: releases a hold after buyer erasure and stays consistent on retry", async () => {
    const db = await erasedBuyer()
    db.referral.commission_amount = 0
    db.service.ledger.create({ affiliate_id: db.affiliate.id, referral_id: db.referral.id, kind: "adjustment", amount: -10, currency_code: "usd", reason: "recalculated", idempotency_key: `adjustment:${db.referral.id}:1` })
    expect(commissionLedger(db)).toBe(0)
    const locks = jest.spyOn(db.scope.resolve("locking"), "execute")
    await reconcileReferral(db.scope, db.referral.id, now)
    expect(locks.mock.calls[0][0]).toBe("data-requests")
    expect(db.referral.status).toBe("approved")
    expect(commissionLedger(db)).toBe(toCents(db.referral.commission_amount))
    const count = db.service.ledger.rows.length
    await reconcileReferral(db.scope, db.referral.id, now)
    expect(db.service.ledger.rows).toHaveLength(count)
  })

  it.each(["refund", "cancellation"])("R1: %s after erased-buyer payout reconciles commission without restoring data", async (state) => {
    const db = await erasedBuyer()
    await reconcileReferral(db.scope, db.referral.id, now)
    await recordPayout(db.scope, { affiliateId: db.affiliate.id, referralIds: [db.referral.id], method: "manual", paidOn: now, createdBy: null })
    if (state === "cancellation") db.order.status = "canceled"
    else paid(db.order, "2026-10-01T12:05:00Z", 62.99)
    await reconcileReferral(db.scope, db.referral.id, now)
    expect(commissionLedger(db)).toBe(toCents(db.referral.commission_amount))
    expect(db.referral.commission_amount).toBeLessThan(10)
    expect(db.referral.status).toBe("paid")
    expect(db.order.email).toBeNull()
    expect(db.referral.reason).toBeNull()
    const count = db.service.ledger.rows.length
    await reconcileReferral(db.scope, db.referral.id, now)
    expect(db.service.ledger.rows).toHaveLength(count)
  })

  it("R1: the hourly path reconciles erased-buyer refunds while free text remains denied", async () => {
    const db = await erasedBuyer()
    paid(db.order, "2026-10-01T12:05:00Z", 62.99)
    expect(await reconcileOpenReferrals(db.scope, now)).toMatchObject({ checked: 1, errors: 0 })
    expect(commissionLedger(db)).toBe(toCents(db.referral.commission_amount))
    const count = db.service.ledger.rows.length
    await expect(withholdReferral(db.scope, db.referral.id, "Private staff text", null)).rejects.toThrow("removed")
    expect(db.service.ledger.rows).toHaveLength(count)
    for (const patch of [{ reason: "Private text" }, { order_id: "order_new" }, { cart_id: "cart_new" }, { code_key: "New personal code" }, { unknown_text: "Private text" }]) {
      await expect(db.service.updateAffiliateReferrals({ id: db.referral.id, commission_amount: 1, ...patch })).rejects.toThrow("removed")
    }
  })

  it("R1: an erased affiliate's existing commission can reconcile without a new personal ledger reason", async () => {
    const db = await erasedBuyer()
    db.markers.push(recordKey(db.affiliate.id))
    paid(db.order, "2026-10-01T12:05:00Z", 62.99)
    await reconcileReferral(db.scope, db.referral.id, now)
    expect(commissionLedger(db)).toBe(toCents(db.referral.commission_amount))
    expect(db.service.ledger.rows.at(-1)?.reason).toBe("refund")
  })
})

// Post-erasure rewards eligibility is an owner/counsel decision, not a writer-boundary rule.
// The active OFF-switch regression lives in workflow.unit.spec.ts.
describe("retained rewards money", () => {
  it.todo("DR7 / R1: after erasure, preserve valid earned rewards through separate eligibility proof OR reverse earned rewards; owner/counsel must decide before automation is enabled")
})

it("R1: cart-credit callers take the data boundary before the cart lock and reuse it for nested writes", async () => {
  const execute = jest.fn(async (_key: string, job: () => Promise<any>) => job())
  const loyalty = { adjust: jest.fn(async (_input: any) => undefined) }
  const scope = { resolve: (key: string): any => key === "locking" ? { execute } : key === "loyalty" ? loyalty : { listEmailSuppressions: async () => [] } }
  installErasureWriteGuards(scope, ["loyalty"])
  await withCartLock(scope, "cart_one", () => loyalty.adjust({ account_id: "account_one", delta_credit_cents: 1, reason: "earned", idempotency_key: "earn:order_one:1" }))
  expect(execute.mock.calls.map(([key]) => key)).toEqual(["data-requests", "loyalty-cart:cart_one"])
})


it("R1: cancellation restoration is a bounded money-only method, not a profile bypass", async () => {
  const restore = jest.fn(async (_orderId: string) => ({ restored_cents: 100, duplicate: false }))
  const loyalty = { restoreRedemption: restore }
  const scope = { resolve: (key: string): any => key === "loyalty" ? loyalty : key === "locking" ? { execute: async (_key: string, job: () => Promise<any>) => job() } : { listEmailSuppressions: async () => [{ id: "supp_one" }] } }
  installErasureWriteGuards(scope, ["loyalty"])
  await expect(loyalty.restoreRedemption("order_one")).resolves.toMatchObject({ restored_cents: 100 })
  expect(restore).toHaveBeenCalledTimes(1)
})

it("R1: retained rewards adjustments also permit the generated ledger insert inside the module transaction", async () => {
  const create = jest.fn(async (row: any) => row)
  const loyalty: any = {
    createLoyaltyLedgerEntries: create,
    // The installed loyalty adjust_ calls this public generated method after updating the account.
    adjust: async function(input: any) {
      return this.createLoyaltyLedgerEntries({ account_id: input.account_id, delta_points: 0, delta_credit_cents: input.delta_credit_cents, delta_clawback_cents: 0, idempotency_key: input.idempotency_key, reason: input.reason, legacy_ref: null, metadata: input.metadata }, { transactionManager: {} })
    },
  }
  const scope = { resolve: (key: string): any => key === "loyalty" ? loyalty : key === "locking" ? { execute: async (_key: string, job: () => Promise<any>) => job() } : { listEmailSuppressions: async ({ email }: any) => ["account_one", "order_one"].some((id) => email.includes(recordKey(id))) ? [{ id: "supp_one" }] : [] } }
  installErasureWriteGuards(scope, ["loyalty"])
  const input = { account_id: "account_one", delta_credit_cents: -100, reason: "earn_reversed", idempotency_key: "earn:order_one:2", metadata: { order_id: "order_one", amount_cents: -100 } }
  await expect(loyalty.adjust(input)).resolves.toMatchObject({ delta_credit_cents: -100 })
  expect(create).toHaveBeenCalledTimes(1)
  await expect(loyalty.createLoyaltyLedgerEntries({ ...input, legacy_ref: "Private text" })).rejects.toThrow("removed")
  await expect(loyalty.createLoyaltyLedgerEntries({ ...input, metadata: { order_id: "order_one", private_text: "Private text" } })).rejects.toThrow("removed")
  expect(create).toHaveBeenCalledTimes(1)
})
