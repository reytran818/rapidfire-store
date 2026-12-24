import { isFullyCaptured } from "../../affiliate/lib/commission"
import type { EarnTier } from "./settings"
import { refundAllocation, type RefundAllocation } from "./refund-allocation"

// Earning maths for the cash-back programme. Integer cents throughout; pure and unit tested.

/**
 * What the cash back is earned on: the order's item subtotal after discounts and after the part paid with store
 * credit. Shipping and tax are excluded, and credit that was spent earns nothing (no cash back on cash back).
 */
export function earnBasisCents(input: { itemSubtotalCents: number; discountSubtotalCents: number; storeCreditCents: number }): number {
  const afterDiscounts = Math.max(0, input.itemSubtotalCents - Math.max(0, input.discountSubtotalCents))
  return Math.max(0, afterDiscounts - Math.max(0, input.storeCreditCents))
}

/** The item subtotal after discounts and BEFORE store credit: it picks the tier band, as in the old app. */
export function bandCents(itemSubtotalCents: number, discountSubtotalCents: number): number {
  return Math.max(0, itemSubtotalCents - Math.max(0, discountSubtotalCents))
}

/** The tier whose band holds `bandAmountCents` (the last tier whose from_cents is not above it). */
export function tierFor(tiers: EarnTier[], bandAmountCents: number): EarnTier {
  let chosen = tiers[0]
  for (const tier of tiers) {
    if (tier.from_cents <= bandAmountCents) {
      chosen = tier
    }
  }
  return chosen
}

/**
 * basis x rate% x multiplier%, rounded half up to the cent, in exact integer arithmetic
 * (rates keep up to three decimals, the multiplier is a whole percent).
 */
export function earnCents(basisCents: number, ratePercent: number, multiplierPercent = 100): number {
  if (!Number.isFinite(ratePercent) || ratePercent <= 0 || basisCents <= 0 || multiplierPercent <= 0) {
    return 0
  }
  const milli = BigInt(Math.round(ratePercent * 1000))
  const numerator = BigInt(Math.round(basisCents)) * milli * BigInt(Math.round(multiplierPercent))
  const denominator = 10_000_000n // 100 (percent) x 1000 (milli) x 100 (multiplier percent)
  return Number((numerator + denominator / 2n) / denominator)
}

/** What a cart would earn once paid, for the bag nudge. */
export function previewEarnCents(input: {
  itemSubtotalCents: number
  discountSubtotalCents: number
  storeCreditCents: number
  tiers: EarnTier[]
  multiplierPercent: number
}): { cents: number; ratePercent: number } {
  const tier = tierFor(input.tiers, bandCents(input.itemSubtotalCents, input.discountSubtotalCents))
  const basis = earnBasisCents(input)
  return { cents: earnCents(basis, tier.rate_percent, input.multiplierPercent), ratePercent: tier.rate_percent }
}

export type EarningTarget = {
  /** Order fully captured (not cancelled): the only state in which cash back is earned. */
  paid: boolean
  /** Share of the item value returned or refunded, 0..1. */
  refundedRatio: number
  /** What the customer should hold in total from this order now (earned less the refund share; 0 when cancelled). */
  targetNetCents: number
  /** When the credit becomes spendable; null until the order is paid. */
  releaseAt: Date | null
}

export type RewardReturn = { id: string; valueCents: number; receivedCents: number }
export type RewardRefund = { id: string; amountCents: number; allocation?: RefundAllocation }
export type RewardReversalInput = {
  earnedCents: number
  itemValueCents: number
  shippingCents: number
  taxCents: number
  storeCreditCents: number
  /** Actual captured cash when fees or other credit lines alter the charged total. */
  capturedCents?: number
  /** Rewards reverse on all cash returned; affiliates can retain the credit-paid item share. */
  reverseOnFullCashRefund?: boolean
  canceled?: boolean
  returns: RewardReturn[]
  refunds: RewardRefund[]
}

const integerCents = (value: number) => {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Rewards require nonnegative safe integer cents")
  return BigInt(value)
}

/**
 * Re-derive the target from all observations, never from the previous target or event order.
 * Item loss = received returns + item refunds - explicitly attributed overlap, capped at original item value.
 * Refunds linked to an unreceived return still count as cash loss. Each return line's overlap is capped by receipt.
 */
export function remainingReward(input: RewardReversalInput): Pick<EarningTarget, "targetNetCents" | "refundedRatio"> {
  const earned = integerCents(input.earnedCents)
  const items = integerCents(input.itemValueCents)
  const shipping = integerCents(input.shippingCents)
  const tax = integerCents(input.taxCents)
  const credit = integerCents(input.storeCreditCents)
  const captured = input.capturedCents === undefined ? items + shipping + tax - credit : integerCents(input.capturedCents)
  if (captured < 0n) throw new Error("Store credit exceeds order value")
  const refunds = new Map<string, RewardRefund>()
  for (const refund of input.refunds) {
    integerCents(refund.amountCents)
    const old = refunds.get(refund.id)
    if (old && (old.amountCents !== refund.amountCents || JSON.stringify(old.allocation) !== JSON.stringify(refund.allocation))) {
      throw new Error("Conflicting refund observations")
    }
    refunds.set(refund.id, refund)
  }
  const refunded = [...refunds.values()].reduce((sum, row) => sum + BigInt(row.amountCents), 0n)
  if (input.canceled || (input.reverseOnFullCashRefund !== false && captured > 0n && refunded >= captured)) return { targetNetCents: 0, refundedRatio: 1 }

  const returns = new Map<string, RewardReturn>()
  for (const row of input.returns) {
    integerCents(row.valueCents)
    integerCents(row.receivedCents)
    if (row.receivedCents > row.valueCents) throw new Error("Return receipt exceeds its item value")
    const old = returns.get(row.id)
    if (old && (old.valueCents !== row.valueCents || old.receivedCents !== row.receivedCents)) throw new Error("Conflicting return observations")
    returns.set(row.id, row)
  }
  const linked = new Map<string, bigint>()
  let refundedItems = 0n
  let refundedShipping = 0n
  let refundedTax = 0n
  for (const refund of refunds.values()) {
    const allocation = refundAllocation(refund.allocation, refund.amountCents)
    refundedItems += BigInt(allocation.items_cents)
    refundedShipping += BigInt(allocation.shipping_cents)
    refundedTax += BigInt(allocation.tax_cents)
    for (const link of allocation.return_links ?? []) {
      const row = returns.get(link.return_item_id)
      if (!row) throw new Error("Refund attribution refers to an unknown return line")
      const amount = (linked.get(row.id) ?? 0n) + BigInt(link.amount_cents)
      if (amount > BigInt(row.valueCents)) throw new Error("Refund attribution exceeds the return line's item value")
      linked.set(row.id, amount)
    }
  }
  if (refundedShipping > shipping || refundedTax > tax) throw new Error("Refund allocation exceeds the order's shipping or tax")
  let lost = refundedItems
  for (const row of returns.values()) {
    const received = BigInt(row.receivedCents)
    const refundedReturn = linked.get(row.id) ?? 0n
    lost += received - (received < refundedReturn ? received : refundedReturn)
  }
  lost = lost > items ? items : lost
  const targetNetCents = items > 0n ? Number((earned * (items - lost) * 2n + items) / (items * 2n)) : input.earnedCents
  return { targetNetCents, refundedRatio: items > 0n ? Number(lost) / input.itemValueCents : 0 }
}

/** Paid status and release timing wrap the same pure reversal function used to validate allocations. */
export function earningTarget(input: RewardReversalInput & {
  orderTotalCents: number
  lastCapturedAt: Date | null
  holdDays: number
}): EarningTarget {
  const remainder = remainingReward(input)
  const paid = !input.canceled && isFullyCaptured(input.orderTotalCents, input.capturedCents ?? 0)
  const releaseAt = paid && input.lastCapturedAt
    ? new Date(input.lastCapturedAt.getTime() + Math.max(0, input.holdDays) * 86_400_000) : null
  return { paid, ...remainder, releaseAt }
}

export type LedgerStep = {
  /** Positive: credit the account; negative: take back. */
  deltaCents: number
}

/**
 * The next ledger movement for an earning: the difference between what the customer should hold and what has been
 * applied so far. Zero means nothing to write. Before the hold ends nothing is applied (the amount is "pending").
 */
export function nextEarningStep(input: { targetNetCents: number; appliedCents: number; released: boolean }): LedgerStep {
  if (!input.released) {
    return { deltaCents: 0 }
  }
  return { deltaCents: input.targetNetCents - input.appliedCents }
}
