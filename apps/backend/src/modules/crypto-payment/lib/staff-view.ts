// Admin views of crypto payments that need a person (staff only: these carry
// transaction hashes and internal reasons, never send them to a customer).
import { ALERT_STATUSES, CANCELED_PAYMENT_ORDER_CODE, staffActionFor, StaffActionPayload } from "./recheck"
import type { SessionStateRow } from "./state"

export type CryptoStaffActionView = {
  payment_session_id: string
  status: SessionStateRow["status"]
  kind: StaffActionPayload["kind"]
  reason: string
  order_id: string | null
  cart_id: string | null
  payment_collection_id: string | null
  chain: string | null
  tx_hash: string | null
  amount: string | null
  flagged_at: string | null
  orphaned_at: string | null
  alerted_at: string | null
}

const iso = (value: Date | string | null | undefined) =>
  value ? (value instanceof Date ? value.toISOString() : value) : null

/** The admin view of a state row, or null when the row needs nobody. */
export function toStaffActionView(row: SessionStateRow): CryptoStaffActionView | null {
  if (!ALERT_STATUSES.includes(row.status)) {
    return null
  }
  const action = staffActionFor(row)
  if (!action) {
    return null
  }
  return {
    payment_session_id: row.payment_session_id,
    status: row.status,
    kind: action.kind,
    reason: action.reason,
    order_id: action.order_id,
    cart_id: row.cart_id ?? null,
    payment_collection_id: row.payment_collection_id ?? null,
    chain: row.chain ?? null,
    tx_hash: row.tx_hash ?? null,
    amount: row.amount ?? null,
    flagged_at: iso(row.flagged_at),
    orphaned_at: iso(row.orphaned_at),
    alerted_at: iso(row.alerted_at ?? null),
  }
}

export type OrderCryptoPayment = {
  id: string
  provider_id?: string | null
  payment_session_id?: string | null
  canceled_at?: Date | string | null
  captured_at?: Date | string | null
}

export type OrderCryptoView = {
  payment_id: string
  payment_session_id: string | null
  payment_status: "canceled" | "captured" | "authorized"
  canceled_at: string | null
  captured_at: string | null
  /** True when staff must act on this order's crypto payment. */
  needs_staff_action: boolean
  message: string | null
  chain: string | null
  tx_hash: string | null
  amount: string | null
  alert: CryptoStaffActionView | null
}

/**
 * The crypto state of one order for the order-page widget. An open order whose
 * crypto payment Medusa canceled always needs staff, even before the re-check
 * job has flagged its row.
 */
export function toOrderCryptoView(
  order: { status?: string | null },
  payment: OrderCryptoPayment,
  row: SessionStateRow | null
): OrderCryptoView {
  const canceled = Boolean(payment.canceled_at)
  const captured = Boolean(payment.captured_at)
  const alert = row ? toStaffActionView(row) : null
  const canceledWhileOpen = canceled && !captured && order.status !== "canceled"
  let message: string | null = null
  if (canceledWhileOpen || alert?.reason.startsWith(CANCELED_PAYMENT_ORDER_CODE)) {
    message =
      "PAID CRYPTO ORDER NEEDS STAFF ACTION: the customer paid on-chain, but this order's crypto payment was " +
      "canceled in Medusa when an earlier checkout attempt failed. It cannot be captured; record the payment by " +
      "hand. Do not treat the order as unpaid."
  } else if (alert) {
    message = `PAID CRYPTO ORDER NEEDS STAFF ACTION: ${alert.reason}`
  }
  return {
    payment_id: payment.id,
    payment_session_id: payment.payment_session_id ?? null,
    payment_status: canceled ? "canceled" : captured ? "captured" : "authorized",
    canceled_at: iso(payment.canceled_at),
    captured_at: iso(payment.captured_at),
    needs_staff_action: Boolean(message),
    message,
    chain: row?.chain ?? null,
    tx_hash: row?.tx_hash ?? null,
    amount: row?.amount ?? null,
    alert,
  }
}

export type AwaitingCaptureView = {
  payment_id: string
  order_id: string | null
  display_id: number | null
  order_status: string | null
  amount: string
  /** The server verified the transfer on-chain (signed verification): the automatic capture will take it; "Capture now" works. */
  verified: boolean
  chain: string | null
  tx_hash: string | null
  created_at: string | null
  age_hours: number | null
}

/** One live, uncaptured crypto payment of an open order, for the "waiting for capture" list. Pure. */
export function toAwaitingCaptureView(
  candidate: { id: string; order_id: string | null; order_status: string | null; amount: unknown; created_at?: unknown },
  verified: boolean,
  extra: { display_id?: number | null; chain?: string | null; tx_hash?: string | null },
  now: Date
): AwaitingCaptureView {
  const created = candidate.created_at ? new Date(candidate.created_at as string) : null
  return {
    payment_id: candidate.id,
    order_id: candidate.order_id,
    display_id: extra.display_id ?? null,
    order_status: candidate.order_status,
    amount: String(candidate.amount ?? ""),
    verified,
    chain: extra.chain ?? null,
    tx_hash: extra.tx_hash ?? null,
    created_at: created ? created.toISOString() : null,
    age_hours: created ? Math.max(0, Math.round(((now.getTime() - created.getTime()) / 3_600_000) * 10) / 10) : null,
  }
}
