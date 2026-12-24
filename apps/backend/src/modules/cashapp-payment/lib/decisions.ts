import { addHours } from "./session"

// Pure rules for the staff flow and the auto-cancel job (unit tested).

export type PaymentState = {
  captured_at?: Date | string | null
  canceled_at?: Date | string | null
  /** Capture rows, partial captures included (captured_at stays empty until fully captured). */
  capture_count?: number
}

const hasCapture = (payment: PaymentState) => Boolean(payment.captured_at) || (payment.capture_count ?? 0) > 0

/** Medusa payment rows exist after authorization. The selected manual Cash App row alone is still unpaid. */
export function orderPaymentCancelBlock(
  cashAppPaymentId: string,
  payments: Array<PaymentState & { id: string }> = []
): "has_capture" | "has_authorization" | null {
  if (payments.some(hasCapture)) return "has_capture"
  if (payments.some((payment) => payment.id !== cashAppPaymentId && !payment.canceled_at)) {
    return "has_authorization"
  }
  return null
}

export type CaptureDecision =
  | { action: "capture" }
  | { action: "noop"; reason: "already_captured"; bookkeeping_only?: boolean }
  | { action: "refuse"; reason: "canceled" | "order_canceled" | "not_cashapp" }

/**
 * Whether "Mark paid" should capture or only repair an irreversible capture.
 * Canceled orders and collections permit bookkeeping without recalculating money state.
 */
export function decideCapture(input: {
  payment: PaymentState
  isCashApp: boolean
  orderStatus?: string | null
  collectionStatus?: string | null
}): CaptureDecision {
  if (!input.isCashApp) {
    return { action: "refuse", reason: "not_cashapp" }
  }
  if (input.orderStatus === "canceled" || input.collectionStatus === "canceled") {
    return input.payment.captured_at
      ? { action: "noop", reason: "already_captured", bookkeeping_only: true }
      : { action: "refuse", reason: "order_canceled" }
  }
  if (input.payment.canceled_at) {
    return { action: "refuse", reason: "canceled" }
  }
  if (input.payment.captured_at) {
    return { action: "noop", reason: "already_captured" }
  }
  return { action: "capture" }
}

export type CancelDecision =
  | { action: "cancel" }
  | { action: "noop"; reason: "already_canceled" }
  | { action: "refuse"; reason: "captured" | "has_capture" | "not_cashapp" | "has_fulfillment" }

/**
 * "Cancel unpaid": only a Cash App order with no capture at all (a partial
 * capture counts: cancelOrderWorkflow would refund it) and no fulfillments.
 */
export function decideCancel(input: {
  payment: PaymentState
  isCashApp: boolean
  orderStatus?: string | null
  activeFulfillments: number
}): CancelDecision {
  if (!input.isCashApp) {
    return { action: "refuse", reason: "not_cashapp" }
  }
  if (input.payment.captured_at) {
    return { action: "refuse", reason: "captured" }
  }
  if (hasCapture(input.payment)) {
    return { action: "refuse", reason: "has_capture" }
  }
  if (input.orderStatus === "canceled") {
    return { action: "noop", reason: "already_canceled" }
  }
  if (input.activeFulfillments > 0) {
    return { action: "refuse", reason: "has_fulfillment" }
  }
  return { action: "cancel" }
}

export type AutoCancelDecision =
  | { action: "cancel"; reason: "unpaid" | "payment_canceled"; due_at: Date }
  | { action: "wait"; due_at: Date }
  | { action: "wait_reported"; due_at: Date }
  | { action: "skip"; reason: "captured" | "order_canceled" }
  | { action: "needs_staff"; reason: "has_fulfillment" | "has_capture" | "has_authorization"; due_at: Date }

/**
 * Unpaid Cash App orders are cancelled `windowHours` after they were placed.
 * When the customer reported paying (and the report was allowed to extend the
 * deadline), staff get `reportedGraceHours` more to match the payment first.
 *
 * An open order whose Cash App payment is already canceled (a checkout that
 * failed after authorizing, then completed with the canceled payment) can
 * never be paid: it is cancelled at once, which releases its stock.
 *
 * Never auto-cancelled, reported for staff instead: an order with a
 * fulfillment, and a payment with any capture row (a partial capture leaves
 * captured_at empty, and cancelOrderWorkflow would refund it).
 */
export function decideAutoCancel(input: {
  placedAt: Date
  now: Date
  windowHours: number
  reportedGraceHours: number
  reportedAt?: Date | null
  payment: PaymentState
  orderStatus?: string | null
  activeFulfillments: number
}): AutoCancelDecision {
  if (input.payment.captured_at) {
    return { action: "skip", reason: "captured" }
  }
  if (input.orderStatus === "canceled") {
    return { action: "skip", reason: "order_canceled" }
  }
  const blocked = (due: Date): AutoCancelDecision | null => {
    if (hasCapture(input.payment)) {
      return { action: "needs_staff", reason: "has_capture", due_at: due }
    }
    if (input.activeFulfillments > 0) {
      return { action: "needs_staff", reason: "has_fulfillment", due_at: due }
    }
    return null
  }
  if (input.payment.canceled_at) {
    return blocked(input.now) ?? { action: "cancel", reason: "payment_canceled", due_at: input.now }
  }
  const baseDue = addHours(input.placedAt, input.windowHours)
  const due = input.reportedAt ? addHours(baseDue, input.reportedGraceHours) : baseDue
  if (input.now.getTime() < baseDue.getTime()) {
    return { action: "wait", due_at: baseDue }
  }
  if (input.now.getTime() < due.getTime()) {
    return { action: "wait_reported", due_at: due }
  }
  return blocked(due) ?? { action: "cancel", reason: "unpaid", due_at: due }
}

/** Txn ids as staff type them ("#d1234abcd ") in one stored form ("D1234ABCD"), or null. */
export function normalizeTxnId(input: unknown): string | null {
  if (typeof input !== "string") {
    return null
  }
  const normalized = input.trim().replace(/^#+/, "").trim().toUpperCase()
  return normalized || null
}

/** What the customer may type as their Cash App name or $cashtag when reporting a payment. */
export function normalizeReportedName(input: unknown): string | undefined {
  if (typeof input !== "string") {
    return undefined
  }
  // Collapse whitespace, strip control characters, keep it short.
  const cleaned = input.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim()
  if (cleaned.length < 2 || cleaned.length > 60) {
    return undefined
  }
  return cleaned
}

export const MAX_CUSTOMER_REPORTS = 5
