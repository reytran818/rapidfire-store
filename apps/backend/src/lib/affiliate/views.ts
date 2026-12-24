import type { AffiliateReferralStatus } from "./types"
import { maskOrderNumber } from "../../modules/affiliate/lib/commission"
import { fromCents, toCents } from "../../modules/affiliate/lib/money"
import type AffiliateModuleService from "../../modules/affiliate/service"

type ReferralRow = {
  id: string
  affiliate_id: string
  status: string
  commission_amount: unknown
  paid_out_amount?: unknown
  clawback_settled_amount?: unknown
  accrued_amount: unknown
  currency_code: string
}

export type Totals = {
  pending: number
  approved: number
  paid: number
  /** Commission cut after a payout was made: taken off the next payout. */
  clawback: number
  /** What is still owed: pending + approved - clawback. Equals the ledger sum. */
  balance: number
  referral_count: number
  currency_code: string
}

/** Balances in major units from referral rows (one affiliate's, or all). */
export function totalsOf(rows: ReferralRow[], currency = "usd"): Totals {
  let pending = 0
  let approved = 0
  let paid = 0
  let clawback = 0
  let count = 0
  for (const r of rows) {
    const commission = toCents(r.commission_amount)
    if (r.status === "pending") pending += commission
    else if (r.status === "approved") approved += commission
    else if (r.status === "paid") {
      const out = toCents(r.paid_out_amount)
      const settled = toCents(r.clawback_settled_amount)
      // Paid = cash actually kept by the affiliate: the payout minus any clawback already netted against a later one.
      paid += out - settled
      clawback += Math.max(0, out - commission - settled)
    }
    if (r.status !== "rejected") count += 1
  }
  return {
    pending: fromCents(pending),
    approved: fromCents(approved),
    paid: fromCents(paid),
    clawback: fromCents(clawback),
    balance: fromCents(pending + approved - clawback),
    referral_count: count,
    currency_code: rows[0]?.currency_code ?? currency,
  }
}

export function num(value: unknown): number {
  return toCents(value) / 100
}

export function iso(value: unknown): string | null {
  return value ? new Date(value as string).toISOString() : null
}

/** A referral as staff see it. The buyer's details are never stored here. */
export function referralView(r: any) {
  return {
    id: r.id,
    affiliate_id: r.affiliate_id,
    code: r.code_key,
    order_id: r.order_id,
    order_display_id: r.order_display_id,
    status: r.status as AffiliateReferralStatus,
    reason: r.reason ?? null,
    currency_code: r.currency_code,
    basis_amount: num(r.basis_amount),
    rate_percent: r.rate_percent,
    accrued_amount: num(r.accrued_amount),
    commission_amount: num(r.commission_amount),
    paid_out_amount: r.paid_out_amount === null || r.paid_out_amount === undefined ? null : num(r.paid_out_amount),
    clawback_settled_amount: num(r.clawback_settled_amount),
    refunded_ratio: r.refunded_ratio ?? 0,
    ordered_at: iso(r.ordered_at),
    paid_at: iso(r.paid_at),
    eligible_at: iso(r.eligible_at),
    approved_at: iso(r.approved_at),
    payout_id: r.payout_id ?? null,
  }
}

/** The same row for the affiliate's own dashboard: a masked order number, no order id, no buyer data. */
export function dashboardReferralView(r: any) {
  return {
    id: r.id,
    order_number: maskOrderNumber(r.order_display_id),
    ordered_at: iso(r.ordered_at),
    commission_amount: num(r.commission_amount),
    status: r.status === "rejected" ? "not_eligible" : (r.status as string),
    currency_code: r.currency_code,
    eligible_at: iso(r.eligible_at),
  }
}

export function payoutView(p: any) {
  return {
    id: p.id,
    affiliate_id: p.affiliate_id,
    amount: num(p.amount),
    clawback_netted: num(p.clawback_netted),
    currency_code: p.currency_code,
    method: p.method,
    reference: p.reference ?? null,
    paid_on: iso(p.paid_on),
    note: p.note ?? null,
    created_by: p.created_by ?? null,
    referral_count: p.referral_count,
  }
}

export function ledgerView(e: any) {
  return {
    id: e.id,
    affiliate_id: e.affiliate_id,
    referral_id: e.referral_id ?? null,
    payout_id: e.payout_id ?? null,
    kind: e.kind,
    amount: num(e.amount),
    currency_code: e.currency_code,
    reason: e.reason ?? null,
    created_by: e.created_by ?? null,
    created_at: iso(e.created_at),
  }
}

export function codeView(c: any, clicks = 0) {
  return {
    id: c.id,
    code: c.code,
    active: c.active,
    promotion_code: c.promotion_code ?? null,
    clicks,
  }
}

/** Total landing counts per code id. */
export async function clickTotals(service: AffiliateModuleService, affiliateId?: string): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  for (let skip = 0; ; skip += 1000) {
    const rows = await service.listAffiliateClickDays(affiliateId ? { affiliate_id: affiliateId } : {}, { take: 1000, skip })
    for (const row of rows) {
      map.set(row.code_id, (map.get(row.code_id) ?? 0) + row.count)
    }
    if (rows.length < 1000) {
      break
    }
  }
  return map
}

/** Every referral row (optionally one affiliate's), paged. */
export async function allReferrals(service: AffiliateModuleService, affiliateId?: string) {
  const out: any[] = []
  for (let skip = 0; ; skip += 500) {
    const rows = await service.listAffiliateReferrals(affiliateId ? { affiliate_id: affiliateId } : {}, {
      take: 500,
      skip,
      order: { ordered_at: "DESC" },
    })
    out.push(...rows)
    if (rows.length < 500) {
      break
    }
  }
  return out
}

/** Public landing link for a code: https://<store>/us?ref=CODE */
export function referralLink(storefrontUrl: string, code: string): string {
  return `${storefrontUrl.replace(/\/+$/, "")}/us?ref=${encodeURIComponent(code)}`
}
