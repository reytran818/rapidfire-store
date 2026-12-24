import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { annotateAudit } from "../../../../../../lib/staff/gate"
import { actorOf, parseOrThrow } from "../../../../../../lib/staff/http"
import { addTrackingToShipped, loadOrderForActions, openFulfillments, shipOrder } from "../../../../../../lib/staff/order-actions"
import { CARRIERS, CARRIER_LABELS, resolveTracking } from "../../../../../../lib/tracking/carriers"

const Body = z
  .object({
    fulfillment_id: z.string().trim().min(3).max(100),
    carrier: z.enum(CARRIERS).nullable().optional(),
    tracking_number: z.string().trim().min(1).max(60),
    notify_customer: z.boolean().optional(),
    // Only for a fulfillment that already shipped: make the new number the only one instead of adding it.
    replace_existing: z.boolean().optional(),
    // Only for a fulfillment that already shipped: send the shipped email again, now with the number.
    resend_email: z.boolean().optional(),
  })
  .strict()

// GET  /admin/staff/orders/:id/tracking   fulfillments of the order, with the tracking the customer sees
// POST /admin/staff/orders/:id/tracking { fulfillment_id, carrier?, tracking_number, notify_customer? }
//   Marks that fulfillment shipped WITH a tracking number and a working carrier link (Medusa's own shipment workflow),
//   which sends the shipped email. Needs `orders.fulfil`. The number is checked lightly against the chosen carrier.
//   When that fulfillment is ALREADY shipped (bulk ship or the core "Mark as shipped" without a number), the number is
//   added to it instead (and the email re-sent only with `resend_email: true`).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const order = await loadOrderForActions(req.scope as never, req.params.id)
  res.json({
    carriers: CARRIERS.map((key) => ({ key, label: CARRIER_LABELS[key] })),
    fulfillments: order.fulfillments.map((f) => ({
      id: f.id,
      shipped_at: f.shipped_at,
      delivered_at: f.delivered_at,
      canceled_at: f.canceled_at,
      open: !f.shipped_at && !f.canceled_at,
      needs_tracking: !!f.shipped_at && !f.canceled_at && !f.labels.some((l) => l.tracking_number || l.tracking_url),
      item_count: f.items.reduce((s, i) => s + i.quantity, 0),
      tracking: f.labels
        .filter((l) => l.tracking_number || l.tracking_url)
        .map((l) => {
          const t = resolveTracking({ trackingNumber: l.tracking_number, trackingUrl: l.tracking_url })
          return { number: t.number, url: t.url, carrier: t.carrierLabel }
        }),
    })),
    has_open_fulfillment: openFulfillments(order).length > 0,
  })
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const actor = actorOf(req)
  const input = parseOrThrow(Body, req.body)
  const tracking = { carrier: input.carrier ?? null, tracking_number: input.tracking_number }
  const existing = (await loadOrderForActions(req.scope as never, req.params.id)).fulfillments.find((f) => f.id === input.fulfillment_id)
  const result =
    existing?.shipped_at && !existing.canceled_at
      ? await addTrackingToShipped(req.scope as never, req.params.id, {
          fulfillmentId: input.fulfillment_id,
          tracking,
          replaceExisting: input.replace_existing === true,
          resendEmail: input.resend_email === true,
        })
      : await shipOrder(req.scope as never, req.params.id, actor, {
          fulfillmentId: input.fulfillment_id,
          tracking,
          noNotification: input.notify_customer === false,
        })
  annotateAudit(res, {
    action: "orders.tracking_added",
    targetType: "order",
    targetId: req.params.id,
    summary: `shipped with tracking (${input.carrier ?? "auto"}); ${result.message}`,
  })
  res.json({ result })
}
