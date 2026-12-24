import { toNumber } from "../email/money"

type Maybe<T> = T | null | undefined

type Order = {
  created_at?: unknown
  status?: string | null
  items?: Array<
    Maybe<{
      detail?: { quantity?: unknown; delivered_quantity?: unknown } | null
    }>
  > | null
  fulfillments?: Array<
    Maybe<{
      shipped_at?: unknown
      delivered_at?: unknown
      canceled_at?: unknown
    }>
  > | null
}
export const DELIVERY_TIMELINE_FIELDS = [
  "created_at",
  "status",
  "items.detail.quantity",
  "items.detail.delivered_quantity",
  "fulfillments.shipped_at",
  "fulfillments.delivered_at",
  "fulfillments.canceled_at",
]
/**
 * `paid` is required: it is the fulfillment guard's answer (deliveryOrderPaid). There is no
 * fallback to the payment collection status, so no caller can get a second definition of paid.
 */
export function deliveryTimeline(order: Order, paid: boolean) {
  const active = (order.fulfillments ?? []).filter(
    (f): f is NonNullable<typeof f> => !!f && !f.canceled_at,
  )
  const items = (order.items ?? []).filter(
    (i): i is NonNullable<typeof i> => !!i,
  )
  return {
    placed: order.created_at,
    paid,
    out: order.status !== "canceled" && active.some((f) => !!f.shipped_at),
    delivered:
      order.status !== "canceled" &&
      active.length > 0 &&
      active.every((f) => !!f.delivered_at) &&
      items.length > 0 &&
      items.every(
        (i) =>
          toNumber(i.detail?.quantity) > 0 &&
          toNumber(i.detail?.delivered_quantity) >=
            toNumber(i.detail?.quantity),
      ),
  }
}
