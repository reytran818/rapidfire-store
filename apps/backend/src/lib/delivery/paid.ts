import {
  isOrderPaid,
  type GuardedOrder,
} from "../../modules/cashapp-payment/lib/fulfillment-guard"

/**
 * "Paid" for the Deliveries screen. It is the fulfillment guard's rule (isOrderPaid), never the
 * payment collection status, so the screen can not say Paid for an order dispatch refuses or the
 * reverse. `total` is the shared original order total (loadPaidCheckTotal).
 */
export function deliveryOrderPaid(
  order:
    | {
        payment_collections?: Array<
          ({ status?: string | null } & NonNullable<NonNullable<GuardedOrder["payment_collections"]>[number]>) | null
        > | null
      }
    | null
    | undefined,
  total: unknown
): boolean {
  if (!order) {
    return false
  }
  return isOrderPaid({ payment_collections: order.payment_collections, total })
}
