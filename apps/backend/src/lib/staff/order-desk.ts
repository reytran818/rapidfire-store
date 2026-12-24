import { isOrderPaid, type GuardedOrder } from "../../modules/cashapp-payment/lib/fulfillment-guard"
import { isCashAppProviderId } from "../../modules/cashapp-payment/lib/session"
import { isImportedHistory } from "./order-views"

type DeskOrder = {
  status: string
  fulfillment_status: string
  custom_display_id?: unknown
  metadata?: Record<string, unknown> | null
  fulfillments?: Array<{ shipped_at?: string | Date | null; canceled_at?: unknown }>
}

function iso(value: string | Date | null | undefined): string | null {
  if (!value) return null
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

// These are imported facts, not Medusa fulfillment events or proof that an order is late.
const LEGACY_STATUSES = new Set(["pending_payment", "order_processing", "awaiting_courier_pickup", "resend", "shipped", "delivered", "cancelled"])

/** No shipping SLA is inferred. A missing promise is unknown, never on time or lost. */
export function orderDeskSignals(order: DeskOrder, delivery: { end?: string | null; eta?: string | null } | null, now = new Date()) {
  const imported = isImportedHistory(order)
  const legacyStatus = order.metadata?.legacy_status
  const shipments = (order.fulfillments ?? [])
    .filter((f) => !f.canceled_at)
    .map((f) => iso(f.shipped_at))
    .filter((date): date is string => date !== null)
    .sort()
  const end = iso(delivery?.end)
  const finished = order.status === "canceled" || order.fulfillment_status === "delivered"
  return {
    is_imported: imported,
    legacy_status: imported && typeof legacyStatus === "string" && LEGACY_STATUSES.has(legacyStatus) ? legacyStatus : null,
    // First active shipment, which can be partial; fulfillment_status still describes the whole order.
    shipped_at: shipments[0] ?? null,
    window_end: end,
    eta: delivery?.eta ?? null,
    expected_delivery_source: imported || !end ? "unknown" : "booked_window",
    overdue: imported ? null : finished ? false : end ? now.getTime() > new Date(end).getTime() : null,
  }
}

/** Keep payment facts visible independently of the fulfillment paid rule. */
export function orderPaymentSignals(order: GuardedOrder & { payment_status: string }) {
  const paid = isOrderPaid(order)
  const allPayments = (order.payment_collections ?? []).flatMap(c => c?.payments ?? [])
  const payments = allPayments.filter(p => isCashAppProviderId(p.provider_id))
  const cashappCanceled = payments.length > 0 && payments.every(p => p.canceled_at)
  const canceled = order.status === "canceled" || (allPayments.length > 0 && allPayments.every(p => p.canceled_at))
  const paidStatus = ["captured", "refunded", "partially_refunded"].includes(order.payment_status) ? order.payment_status : "paid"
  const incompleteStatus = ["partially_captured", "refunded", "partially_refunded"].includes(order.payment_status) ? order.payment_status : "not_paid"
  const cashappStatus = !payments.length ? null
    : cashappCanceled ? "canceled"
      : !paid ? canceled ? "canceled" : "awaiting_payment"
      : ["refunded", "partially_refunded"].includes(order.payment_status) ? order.payment_status : "paid"
  return {
    payment_status: paid ? paidStatus : canceled ? "canceled" : incompleteStatus,
    paid,
    core_payment_status: order.payment_status,
    cashapp_status: cashappStatus,
  }
}
