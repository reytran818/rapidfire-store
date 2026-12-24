// First-order free shipping (parity D8). A buyer's first order is the first NON-CANCELLED (and not draft) order
// for their customer account or, for guests, their normalised email. The server decides (the
// promotion context hook and the completion guard); nothing here reads a client field.

/**
 * Lower case, trimmed; "+tag" removed; Gmail-style dots removed for gmail.com / googlemail.com.
 * Null when it is not an email address.
 */
export function normaliseBuyerEmail(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null
  }
  const value = raw.trim().toLowerCase()
  const at = value.lastIndexOf("@")
  if (at < 1 || at === value.length - 1 || /\s/.test(value)) {
    return null
  }
  let local = value.slice(0, at)
  let domain = value.slice(at + 1)
  if (domain === "googlemail.com") {
    domain = "gmail.com"
  }
  const plus = local.indexOf("+")
  if (plus > 0) {
    local = local.slice(0, plus)
  }
  if (domain === "gmail.com") {
    local = local.replace(/\./g, "")
  }
  return local ? `${local}@${domain}` : null
}

export type PriorOrder = {
  id: string
  status?: string | null
  customer_id?: string | null
  email?: string | null
}

/** True when an order counts as a previous purchase (anything not cancelled). */
export function countsAsPriorOrder(order: Pick<PriorOrder, "status">): boolean {
  // Cancelled orders never count; a draft order (staff-created, not placed) is not a purchase yet.
  return !["canceled", "cancelled", "draft"].includes((order.status ?? "").toLowerCase())
}

/**
 * Whether the buyer has no earlier non-cancelled order. `orders` are candidate orders already
 * narrowed to the buyer's customer id and/or email; each is re-checked here so the maths does
 * not depend on the query. `excludeOrderId` leaves out the order being evaluated.
 */
export function isFirstOrder(input: {
  customerId?: string | null
  email?: string | null
  orders: PriorOrder[]
  excludeOrderId?: string | null
}): boolean {
  const email = normaliseBuyerEmail(input.email)
  for (const order of input.orders) {
    if (order.id === input.excludeOrderId || !countsAsPriorOrder(order)) {
      continue
    }
    if (input.customerId && order.customer_id === input.customerId) {
      return false
    }
    if (email && normaliseBuyerEmail(order.email) === email) {
      return false
    }
  }
  return true
}

/** The free shipping applies: setting on, first order, item subtotal at or above the threshold. */
export function firstOrderShippingApplies(input: {
  enabled: boolean
  thresholdCents: number
  itemSubtotalCents: number
  firstOrder: boolean
}): boolean {
  return input.enabled && input.firstOrder && input.itemSubtotalCents >= input.thresholdCents
}

export const FIRST_ORDER_PROMOTION_CODE = "FIRST-ORDER-FREE-SHIPPING"
/** Context attribute set by the promotion-context hook and read by the promotion's rules. */
export const FIRST_ORDER_CONTEXT_KEY = "rf_first_order"
