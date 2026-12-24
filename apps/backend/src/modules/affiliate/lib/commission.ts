import { remainingReward, type RewardReturn, type RewardRefund } from "../../loyalty/lib/earn"

// Commission maths, all in integer cents. Pure and unit tested.

/**
 * Commission basis: the item subtotal after discounts. Shipping and tax are
 * excluded. `itemSubtotalCents` is before discounts and excludes tax;
 * `discountSubtotalCents` is the discount excluding tax.
 */
export function basisCents(itemSubtotalCents: number, discountSubtotalCents: number): number {
  return Math.max(0, itemSubtotalCents - Math.max(0, discountSubtotalCents))
}

/** basis x rate%, rounded half up to the cent. */
export function commissionCents(basis: number, ratePercent: number): number {
  if (!Number.isFinite(ratePercent) || ratePercent <= 0 || basis <= 0) {
    return 0
  }
  // basis (cents) * percent / 100, exact in integers via basis * (percent * 1000) / 100000.
  const scaled = Math.round(ratePercent * 1000)
  return Math.floor((basis * scaled + 50_000) / 100_000)
}

export type ReconcileInput = {
  accruedCents: number
  /** Order cancelled (cancelOrderWorkflow). */
  canceled: boolean
  /** Every original item quantity has been received, regardless of rounded return values. */
  allItemsReturned?: boolean
  orderTotalCents: number
  capturedCents: number
  /** The commission basis stored on the referral (item subtotal after discounts). */
  basisCents: number
  shippingCents: number
  taxCents: number
  /** Original item values and persisted cash allocations, including explicit return overlap. */
  returns: RewardReturn[]
  refunds: RewardRefund[]
  /** A cash-only refund does not restore redeemed credit or reverse its commission basis. */
  reverseOnFullCashRefund?: boolean
  lastCapturedAt: Date | null
  holdDays: number
  now: Date
  currentStatus: "pending" | "approved" | "paid" | "reversed" | "rejected"
}

export type ReconcileResult = {
  status: "pending" | "approved" | "paid" | "reversed" | "rejected"
  commissionCents: number
  refundedRatio: number
  paid: boolean
  eligibleAt: Date | null
}

/** Paid = the whole order total was captured. */
export function isFullyCaptured(orderTotalCents: number, capturedCents: number): boolean {
  return orderTotalCents > 0 && capturedCents >= orderTotalCents
}

/**
 * Where a referral stands now. A refund reduces the commission in proportion
 * to the share of item value lost, using the same allocation and overlap rules as rewards;
 * cancellation, receipt of every original item or a full refund reverses it. Approval needs the order paid in
 * full, not cancelled, and the hold period (counted from the last capture)
 * over. A referral already paid out stays "paid": a later reduction shows up
 * as a clawback (paid_out minus commission), never as a status change.
 */
export function reconcile(input: ReconcileInput): ReconcileResult {
  const { accruedCents, now } = input
  if (input.currentStatus === "rejected") {
    return { status: "rejected", commissionCents: 0, refundedRatio: 0, paid: false, eligibleAt: null }
  }
  const captured = Math.max(0, input.capturedCents)
  const remainder = remainingReward({
    earnedCents: accruedCents,
    itemValueCents: input.basisCents,
    shippingCents: input.shippingCents,
    taxCents: input.taxCents,
    storeCreditCents: 0,
    capturedCents: captured,
    canceled: input.canceled || input.allItemsReturned,
    reverseOnFullCashRefund: input.reverseOnFullCashRefund,
    returns: input.returns,
    refunds: input.refunds,
  })
  const ratio = remainder.refundedRatio
  const paid = isFullyCaptured(input.orderTotalCents, captured)
  const eligibleAt =
    paid && input.lastCapturedAt ? new Date(input.lastCapturedAt.getTime() + input.holdDays * 86_400_000) : null

  // Shared derivation uses integer numerator/denominator arithmetic and rounds half up once.
  const commission = remainder.targetNetCents

  if (commission === 0) {
    // Nothing owed. A payout already made stays "paid" (the clawback is paid_out - 0).
    return {
      status: input.currentStatus === "paid" ? "paid" : "reversed",
      commissionCents: 0,
      refundedRatio: ratio,
      paid,
      eligibleAt,
    }
  }
  if (input.currentStatus === "paid") {
    return { status: "paid", commissionCents: commission, refundedRatio: ratio, paid, eligibleAt }
  }
  const approved = paid && eligibleAt !== null && now.getTime() >= eligibleAt.getTime()
  return {
    status: approved ? "approved" : "pending",
    commissionCents: commission,
    refundedRatio: ratio,
    paid,
    eligibleAt,
  }
}

/** Mask an order number for the affiliate dashboard: only the last 3 characters show. */
export function maskOrderNumber(displayId: string | number | null | undefined): string {
  const text = displayId === null || displayId === undefined ? "" : String(displayId).trim()
  if (!text) {
    return "#•••"
  }
  return `#•••${text.slice(-3)}`
}
