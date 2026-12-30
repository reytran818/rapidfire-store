import type { HttpTypes } from "@medusajs/types"
import { ORDERS_PAGE_SIZE, lineQuantity, type OrdersPageFetch } from "@lib/util/order-paging"

// Shop settings can supply a subset in display order. Eligibility still comes from the data.
export const defaultDashboardBlocks = [
  "current", "buyAgain", "recent", "guestNote", "credit", "refer", "suggestions", "viewed",
] as const

export type DashboardBlock = typeof defaultDashboardBlocks[number]

export function greeting(name?: string | null) {
  return name?.trim() ? `Hello, ${name.trim()}` : "Hello"
}

export function profileStep(customer: HttpTypes.StoreCustomer | null) {
  if (!customer?.first_name?.trim()) return customer?.last_name?.trim() ? "Add your first name" : "Add your name"
  if (!customer.last_name?.trim()) return "Add your last name"
  if (!customer.phone?.trim()) return "Add a phone number"
  if (!customer.addresses?.some((address) => address.is_default_billing)) return "Add a billing address"
  return null
}

const payments: Record<string, string> = {
  captured: "Paid",
  partially_captured: "Partly paid",
  authorized: "Payment authorized",
  partially_authorized: "Payment partly authorized",
  awaiting: "Payment pending",
  not_paid: "Unpaid",
  canceled: "Payment cancelled",
  refunded: "Refunded",
  partially_refunded: "Partly refunded",
  requires_action: "Payment needs attention",
}

const shipping: Record<string, string> = {
  partially_fulfilled: "Packing your order",
  fulfilled: "Packed, ready to ship",
  partially_shipped: "Partly shipped",
  shipped: "Shipped",
  partially_delivered: "Partly delivered",
  delivered: "Delivered",
  canceled: "Fulfillment cancelled",
}

// What the payment record says about money once the order is cancelled. A cancelled order that was never
// captured was never charged. Captured money is only called refunded when the record says so.
// `not_paid` is also what Medusa returns for an order with no payment record at all, so it proves nothing about a charge.
// `partially_authorized` and `requires_action` mean a payment exists that is not settled either way: no claim is made.
const notCharged = ["canceled", "awaiting", "authorized"]
const cancelledPayments: Record<string, string> = {
  captured: "Payment received. No refund is recorded yet",
  partially_captured: "Part of your payment was received. No refund is recorded yet",
  partially_refunded: "Partly refunded. The rest is not refunded yet",
  refunded: "Refunded",
}

/** The one wording for money on a cancelled order, or null when the order is not cancelled. */
export function cancelledPayment(order: Pick<HttpTypes.StoreOrder, "status" | "payment_status">) {
  if (order.status !== "canceled") return null
  const pay = order.payment_status
  if (notCharged.includes(pay)) return "Cancelled, you were not charged"
  if (pay === "not_paid") return "Cancelled. No payment is recorded"
  return cancelledPayments[pay] ?? payments[pay] ?? "Payment status unavailable"
}

export type StepState = "done" | "partly" | "todo"

// Payment and shipping are independent. An authorization isn't a capture and
// a single package arriving does not prove the rest has even shipped. A step that
// is already behind a later one (shipped, before a partial delivery) stays done.
// Everything has shipped only when every line's shipped units reach its ordered units (items are already in the list read).
function allUnitsShipped(order: HttpTypes.StoreOrder) {
  const items = (order.items ?? []) as unknown as { quantity?: number | null; detail?: { quantity?: number | null; shipped_quantity?: number | null } | null }[]
  return items.length > 0 && items.every((item) => {
    const shipped = item.detail?.shipped_quantity
    return typeof shipped === "number" && shipped >= lineQuantity(item) && lineQuantity(item) > 0
  })
}

export function orderState(order: HttpTypes.StoreOrder) {
  const { payment_status: pay, fulfillment_status: stage, status } = order
  const cancelled = status === "canceled"
  const closed = status === "completed" || status === "archived"
  const delivered = stage === "delivered"
  const active = !cancelled && !closed && !delivered && pay !== "refunded" && status !== "draft"
  const received = ["captured", "partially_refunded", "refunded"].includes(pay)
  let payment = payments[pay] ?? "Payment status unavailable"
  if (cancelled) payment = cancelledPayment(order) ?? payment
  let title = shipping[stage] ?? "Order placed"
  if (cancelled) title = "Cancelled"
  else if (delivered) title = "Delivered"
  else if (closed) title = status === "archived" ? "Archived" : "Completed"
  else if (stage === "not_fulfilled") {
    if (pay === "refunded") title = "Refunded"
    else if (pay === "captured") title = "Waiting to ship"
    else if (["authorized", "not_paid", "awaiting", "partially_authorized"].includes(pay)) title = "Awaiting payment"
  }
  const shippedAll = stage === "shipped" || stage === "delivered" || (stage === "partially_delivered" && allUnitsShipped(order))
  const states: StepState[] = [
    "done",
    received ? "done" : pay === "partially_captured" ? "partly" : "todo",
    shippedAll ? "done" : stage === "partially_shipped" || stage === "partially_delivered" ? "partly" : "todo",
    delivered ? "done" : stage === "partially_delivered" ? "partly" : "todo",
  ]
  return { title, payment, active, states, steps: states.map((state) => state === "done") }
}

/** The store list is newest first. Keep a single DOM instance of each order. */
export function dashboardOrders(orders: HttpTypes.StoreOrder[] | null) {
  if (!orders) return null
  const hero = orders.find((order) => orderState(order).active) ?? null
  return { hero, recent: orders.filter((order) => order.id !== hero?.id).slice(0, 3) }
}

const MAX_OPEN_ORDER_PAGES = 3

/** Stop as soon as we have both the recent receipts and the newest open order.
 * Retain only the first page's recent rows while checking older history. */
export async function readDashboardOrders(fetchPage: (page: number) => Promise<OrdersPageFetch>) {
  const first = await fetchPage(1)
  if (!first.ok || !Array.isArray(first.orders) || (first.count && !first.orders.length)) return null
  const history = dashboardOrders(first.orders as HttpTypes.StoreOrder[])
  if (!history || history.hero) return history
  // Bounded: a long closed history must not hold the account page behind many serial reads.
  for (let page = 2; page <= MAX_OPEN_ORDER_PAGES && (page - 1) * ORDERS_PAGE_SIZE < first.count; page++) {
    const older = await fetchPage(page)
    if (!older.ok || !older.orders?.length) return null
    const hero = dashboardOrders(older.orders as HttpTypes.StoreOrder[])?.hero
    if (hero) return { ...history, hero }
  }
  return history
}
