// Redemption maths: how much store credit a cart may use. Pure, integer cents.

export type RedeemInput = {
  /** Balance not held by another cart (store_credit_cents less other active holds), cents. */
  availableCents: number
  /** Money the shopper owes back after a refund of spent credit; any amount blocks redemption. */
  clawbackCents: number
  /** Item subtotal after discounts, before store credit. */
  itemBasisCents: number
  /** Cart total before store credit (items + shipping + tax - discounts). */
  totalBeforeCreditCents: number
  minOrderCents: number
  maxPercent: number
  minCashDueCents: number
}

export type RedeemCap = {
  maxCents: number
  /** Why nothing can be applied (storefront-safe words), or null. */
  reason: null | "clawback" | "below_minimum" | "no_balance" | "nothing_payable"
}

/**
 * The most credit a cart can use: never more than the usable balance, never more than the item subtotal after
 * discounts (so shipping is still paid), never above the configured share of it, never so much that less than the
 * minimum cash due is left for a real payment method, and nothing at all below the minimum order or while the
 * account owes a clawback.
 */
export function maxRedeemCents(input: RedeemInput): RedeemCap {
  if (input.clawbackCents > 0) {
    return { maxCents: 0, reason: "clawback" }
  }
  if (input.availableCents <= 0) {
    return { maxCents: 0, reason: "no_balance" }
  }
  if (input.itemBasisCents <= 0 || input.itemBasisCents < input.minOrderCents) {
    return { maxCents: 0, reason: "below_minimum" }
  }
  const byPercent = Math.floor((input.itemBasisCents * Math.min(100, Math.max(0, input.maxPercent))) / 100)
  const byPayable = input.totalBeforeCreditCents - Math.max(0, input.minCashDueCents)
  const cap = Math.max(0, Math.min(input.availableCents, input.itemBasisCents, byPercent, byPayable))
  return cap > 0 ? { maxCents: cap, reason: null } : { maxCents: 0, reason: "nothing_payable" }
}

/** What a request may apply: the requested amount (null = all) clamped to the cap. */
export function clampRedeemCents(requestedCents: number | null, cap: RedeemCap): number {
  if (requestedCents === null) {
    return cap.maxCents
  }
  if (!Number.isFinite(requestedCents)) {
    return 0
  }
  return Math.max(0, Math.min(Math.floor(requestedCents), cap.maxCents))
}

/** Balance a new hold may use: the balance less every other active hold, never below zero. */
export function availableToHold(balanceCents: number, otherHoldsCents: number): number {
  return Math.max(0, balanceCents - Math.max(0, otherHoldsCents))
}

/**
 * Splits a take-back between the balance and the clawback. The balance never goes below zero: whatever it cannot
 * cover is recorded as a clawback that blocks redemption until it is repaid.
 */
export function planTakeBack(balanceCents: number, takeBackCents: number): { debitCents: number; clawbackCents: number } {
  const take = Math.max(0, takeBackCents)
  const debit = Math.min(Math.max(0, balanceCents), take)
  return { debitCents: debit, clawbackCents: take - debit }
}

/** Splits an incoming credit between repaying the clawback and the balance. */
export function planRepay(clawbackCents: number, creditCents: number): { repayCents: number; toBalanceCents: number } {
  const credit = Math.max(0, creditCents)
  const repay = Math.min(Math.max(0, clawbackCents), credit)
  return { repayCents: repay, toBalanceCents: credit - repay }
}
