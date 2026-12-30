import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  deliveryTimeline,
  DELIVERY_TIMELINE_FIELDS,
} from "../../../lib/delivery/timeline"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { deliveryService } from "../../../lib/delivery/guard"
import { publicHold } from "../../../lib/delivery/availability"
import { parseOrThrow } from "../../../lib/staff/http"
import { deliveryOrderPaid } from "../../../lib/delivery/paid"
import { isFullyRefunded, loadPaidCheckTotals } from "../../../modules/cashapp-payment/lib/fulfillment-guard"

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) {
  const { day, offset } = parseOrThrow(
    z.object({
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      offset: z.coerce.number().int().min(0).default(0),
    }),
    req.query,
  )
  const service = deliveryService(req.scope)
  const page = await service.listDeliveryHolds(
    { day, released_at: null, order_id: { $ne: null } },
    { take: 101, skip: offset, order: { start: "ASC", id: "ASC" } },
  )
  const holds = page.slice(0, 100)
  const { data } = holds.length
    ? await req.scope.resolve(ContainerRegistrationKeys.QUERY).graph({
        entity: "order",
        fields: [
          ...DELIVERY_TIMELINE_FIELDS,
          "id",
          "display_id",
          "status",
          "shipping_address.city",
          "shipping_address.postal_code",
          "payment_collections.id",
          "payment_collections.payments.id",
          "payment_collections.payments.provider_id",
          "payment_collections.payments.amount",
          "payment_collections.payments.raw_amount",
          "payment_collections.payments.captured_at",
          "payment_collections.payments.canceled_at",
          "payment_collections.payments.captures.amount",
          "payment_collections.payments.captures.raw_amount",
          "payment_collections.payments.metadata",
          "payment_collections.payments.refunds.id",
          "payment_collections.payments.refunds.metadata",
          "payment_collections.payments.refunds.amount",
          "payment_collections.payments.refunds.raw_amount",
          "fulfillments.shipped_at",
          "fulfillments.delivered_at",
          "fulfillments.canceled_at",
        ],
        filters: { id: holds.map((h) => h.order_id!) },
      })
    : { data: [] }
  const totals = await loadPaidCheckTotals(
    req.scope,
    data.map((o: { id: string }) => o.id),
  )
  const orders = holds.map((h) => {
    const o = data.find((o) => o.id === h.order_id)
    const paid = o ? deliveryOrderPaid(o as never, totals.get(o.id)) : false
    // Refunded in full is still "paid" for the timeline above, but it is not a delivery to make: the screen says so.
    const refunded = o ? isFullyRefunded({ total: totals.get(o.id), payment_collections: o.payment_collections as never }) : false
    const cashapp =
      o?.payment_collections?.some((p: any) =>
        p.payments?.some((p: any) => p.provider_id === "pp_cashapp_default"),
      ) ?? false
    return {
      order_id: h.order_id,
      display_id: o?.display_id,
      status: o?.status,
      delivery: publicHold(h as never),
      area: o?.shipping_address?.city ?? h.zip,
      zip: h.zip,
      payment_status: refunded ? "Refunded" : paid ? "Paid" : "Not paid",
      cashapp_unpaid: cashapp && !paid,
      attention_reason: h.attention_reason,
      out: o ? deliveryTimeline(o, paid).out : false,
      delivered: o ? deliveryTimeline(o, paid).delivered : false,
    }
  })
  res.json({
    day,
    orders,
    next_offset: page.length > 100 ? offset + 100 : null,
  })
}
