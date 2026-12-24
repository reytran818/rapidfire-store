// Who may review a product: a customer with a PAID order that contains it. "Paid" is judged from the payment
// collections (captured money net of refunds), not from a status string a client could influence, and a canceled
// order never counts. A customer reviews a product once (a rejected review still counts, so a rejection cannot be
// retried until it is accepted).

type Num = unknown

export type EligibilityOrder = {
  id: string
  status?: string | null
  created_at?: Date | string | null
  items?: Array<{ product_id?: string | null } | null> | null
  payment_collections?: Array<{
    status?: string | null
    captured_amount?: Num
    refunded_amount?: Num
  } | null> | null
}

export const ORDER_FIELDS = [
  "id",
  "status",
  "created_at",
  "items.product_id",
  "payment_collections.status",
  "payment_collections.captured_amount",
  "payment_collections.refunded_amount",
]

function amount(value: Num): number {
  if (value === null || value === undefined) return 0
  if (typeof value === "number") return Number.isFinite(value) ? value : 0
  if (typeof value === "string") {
    const n = Number(value)
    return Number.isFinite(n) ? n : 0
  }
  if (typeof value === "object") {
    // BigNumber-like: { value: "12.5" } or something with toString/valueOf
    const raw = (value as { value?: unknown; numeric_?: unknown }).value ?? (value as { numeric_?: unknown }).numeric_
    if (raw !== undefined) return amount(raw)
    const n = Number((value as { toString(): string }).toString())
    return Number.isFinite(n) ? n : 0
  }
  return 0
}

/** Money was taken and not all of it refunded. */
export function isPaidOrder(order: EligibilityOrder): boolean {
  if (order.status === "canceled" || order.status === "draft") return false
  return (order.payment_collections ?? []).some((c) => {
    if (!c) return false
    const captured = amount(c.captured_amount)
    const refunded = amount(c.refunded_amount)
    return captured > 0 && refunded < captured
  })
}

export function orderHasProduct(order: EligibilityOrder, productId: string): boolean {
  return (order.items ?? []).some((i) => i?.product_id === productId)
}

export type EligibilityReason = "ok" | "no_paid_order" | "already_reviewed"

export type Eligibility = { eligible: boolean; reason: EligibilityReason; order_id: string | null }

/**
 * `existingReviewProductIds`: product ids this customer already has a review for (any status).
 * The newest qualifying order is the one the review is attached to.
 */
export function evaluateEligibility(input: {
  productId: string
  orders: EligibilityOrder[]
  alreadyReviewed: boolean
}): Eligibility {
  if (input.alreadyReviewed) return { eligible: false, reason: "already_reviewed", order_id: null }
  const qualifying = input.orders
    .filter((o) => isPaidOrder(o) && orderHasProduct(o, input.productId))
    .sort((a, b) => new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime())
  if (!qualifying.length) return { eligible: false, reason: "no_paid_order", order_id: null }
  return { eligible: true, reason: "ok", order_id: qualifying[0].id }
}
