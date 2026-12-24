import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  deliveryTimeline,
  DELIVERY_TIMELINE_FIELDS,
} from "../../../../../lib/delivery/timeline"
import { deliveryOrderPaid } from "../../../../../lib/delivery/paid"
import { loadPaidCheckTotal } from "../../../../../modules/cashapp-payment/lib/fulfillment-guard"
import { orderDeliveryView } from "../../../../../lib/delivery/orders"

// Same bearer-order-id access as the existing tracking endpoint; no address or staff fields.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store")
  const delivery = await orderDeliveryView(req.scope, req.params.id)
  if (!delivery) {
    res.json({ delivery: null, timeline: null })
    return
  }
  const { data } = await req.scope
    .resolve(ContainerRegistrationKeys.QUERY)
    .graph({
      entity: "order",
      fields: [
        "id",
        ...DELIVERY_TIMELINE_FIELDS,
        "payment_collections.id",
        "payment_collections.payments.id",
        "payment_collections.payments.provider_id",
        "payment_collections.payments.amount",
        "payment_collections.payments.raw_amount",
        "payment_collections.payments.captured_at",
        "payment_collections.payments.canceled_at",
      ],
      filters: { id: req.params.id, is_draft_order: false },
    })
  const order = data[0]
  const paid = order
    ? deliveryOrderPaid(
        order as never,
        await loadPaidCheckTotal(req.scope, req.params.id),
      )
    : false
  res.json({
    delivery: order ? delivery : null,
    timeline: order ? deliveryTimeline(order, paid) : null,
  })
}
