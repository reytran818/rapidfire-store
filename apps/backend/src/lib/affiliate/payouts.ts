import { createHash } from "node:crypto"
import { MedusaError } from "@medusajs/framework/utils"
import { fromCents, toCents } from "../../modules/affiliate/lib/money"
import { reconcileReferralLocked } from "./referrals"
import { affiliateService, withAffiliateTransaction, type Scope } from "./service"

export type PayoutInput = {
  affiliateId: string
  referralIds: string[]
  method: string
  reference?: string | null
  paidOn: Date
  note?: string | null
  /** The amount staff typed: the selected commissions minus the outstanding clawback, to the cent. */
  amount?: number | null
  createdBy: string | null
}

type ReferralRow = {
  id: string
  commission_amount: unknown
  paid_out_amount?: unknown
  clawback_settled_amount?: unknown
}

/** What a reduced, already-paid commission still owes back: paid out - commission - already netted. */
export function outstandingClawbackCents(r: ReferralRow): number {
  return Math.max(0, toCents(r.paid_out_amount) - toCents(r.commission_amount) - toCents(r.clawback_settled_amount))
}

/** What a payout of these approved commissions would send now: their sum minus the affiliate's outstanding clawback. */
export function payoutPreview(approved: ReferralRow[], paid: ReferralRow[]) {
  const selectedCents = approved.reduce((sum, r) => sum + toCents(r.commission_amount), 0)
  const clawbackCents = paid.reduce((sum, r) => sum + outstandingClawbackCents(r), 0)
  return { selectedCents, clawbackCents, netCents: selectedCents - clawbackCents }
}

/**
 * Records a payout staff made by hand. Nothing is paid automatically.
 * Under the affiliate database transaction lock, selected and paid referrals are reconciled. The selection must
 * still be `approved` and belong to the affiliate. The affiliate's outstanding clawback (commission reduced after it was
 * paid) is netted: the amount sent = selected commissions - clawback, and the typed amount must equal that to the cent.
 * If the clawback is as large as the selection the payout is refused (select more, or wait). Ledger: one payout row of
 * minus the selected commissions, plus one positive adjustment row that settles the clawback; the referrals become
 * `paid` and the clawback referrals record how much was netted.
 */
export async function recordPayout(scope: Scope, input: PayoutInput) {
  const ids = [...new Set(input.referralIds)]
  if (!ids.length) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Select at least one approved commission")
  }
  const requestKey = `payout:${createHash("sha256").update(JSON.stringify([input.affiliateId, [...ids].sort()])).digest("hex")}`
  return withAffiliateTransaction(scope, input.affiliateId, async (scope) => {
    const service = affiliateService(scope)
    const [recorded] = await service.listAffiliateLedgerEntries({ idempotency_key: requestKey }, { take: 1 })
    if (recorded?.payout_id) {
      const [payout] = await service.listAffiliatePayouts({ id: recorded.payout_id }, { take: 1 })
      if (!payout) throw new Error("Recorded payout is missing")
      if (input.amount != null && toCents(input.amount) !== toCents(payout.amount)) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, "The amount must equal the recorded payout")
      }
      return payout
    }
    const paidIds: string[] = []
    for (let skip = 0; ; skip += 200) {
      const rows = await service.listAffiliateReferrals({ affiliate_id: input.affiliateId, status: "paid" }, { take: 200, skip, order: { id: "ASC" } })
      paidIds.push(...rows.map((row) => row.id))
      if (rows.length < 200) break
    }
    const [affiliate] = await service.listAffiliates({ id: input.affiliateId }, { take: 1 })
    if (!affiliate) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "Affiliate not found")
    }
    for (const id of new Set([...ids, ...paidIds])) {
      await reconcileReferralLocked(scope, id)
    }
    const referrals = await service.listAffiliateReferrals({ id: ids }, { take: ids.length })
    if (referrals.length !== ids.length || referrals.some((r) => r.affiliate_id !== affiliate.id)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "A selected commission does not belong to this affiliate")
    }
    const notApproved = referrals.filter((r) => r.status !== "approved" || r.payout_id)
    if (notApproved.length) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `Only approved commissions can be paid out (not approved now: ${notApproved.map((r) => r.order_display_id ?? r.order_id).join(", ")})`
      )
    }
    const currencies = new Set(referrals.map((r) => r.currency_code))
    if (currencies.size !== 1) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "One payout covers one currency")
    }
    const paidRows = await service.listAffiliateReferrals({ id: paidIds }, { take: paidIds.length || 1 })
    const { selectedCents, clawbackCents, netCents } = payoutPreview(referrals, paidRows)
    if (selectedCents <= 0) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Nothing to pay")
    }
    if (netCents <= 0) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `The outstanding clawback (${fromCents(clawbackCents).toFixed(2)}) is at least the selected commissions (${fromCents(selectedCents).toFixed(2)}): select more, or wait for more commission`
      )
    }
    if (input.amount !== null && input.amount !== undefined && toCents(input.amount) !== netCents) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `The amount must equal the selected commissions (${fromCents(selectedCents).toFixed(2)}) minus the clawback (${fromCents(clawbackCents).toFixed(2)}) = ${fromCents(netCents).toFixed(2)}`
      )
    }
    const currency = [...currencies][0]
    const payout = await service.createAffiliatePayouts({
      affiliate_id: affiliate.id,
      amount: fromCents(netCents),
      clawback_netted: fromCents(clawbackCents),
      currency_code: currency,
      method: input.method,
      reference: input.reference ?? null,
      paid_on: input.paidOn,
      note: input.note ?? null,
      created_by: input.createdBy,
      referral_count: referrals.length,
    })
    await service.createAffiliateLedgerEntries({
      affiliate_id: affiliate.id,
      payout_id: payout.id,
      kind: "payout",
      amount: -fromCents(selectedCents),
      currency_code: currency,
      reason: "payout",
      created_by: input.createdBy,
      idempotency_key: requestKey,
    })
    if (clawbackCents > 0) {
      await service.createAffiliateLedgerEntries({
        affiliate_id: affiliate.id,
        payout_id: payout.id,
        kind: "adjustment",
        amount: fromCents(clawbackCents),
        currency_code: currency,
        reason: "clawback",
        created_by: input.createdBy,
        idempotency_key: `clawback:${payout.id}`,
      })
      for (const r of paidRows) {
        const owed = outstandingClawbackCents(r)
        if (owed > 0) {
          await service.updateAffiliateReferrals({
            id: r.id,
            clawback_settled_amount: fromCents(toCents(r.clawback_settled_amount) + owed),
          })
        }
      }
    }
    for (const r of referrals) {
      await service.updateAffiliateReferrals({
        id: r.id,
        status: "paid",
        payout_id: payout.id,
        paid_out_amount: r.commission_amount,
      })
    }
    return payout
  })
}
