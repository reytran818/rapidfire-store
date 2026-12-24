import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { getOrdersListWorkflow } from "@medusajs/core-flows"
import { z } from "@medusajs/framework/zod"
import {
  publicHold,
  availableWindows,
} from "../../../../../lib/delivery/availability"
import {
  orderDelivery,
  orderDeliveryAttention,
} from "../../../../../lib/delivery/orders"
import { actorOf, parseOrThrow } from "../../../../../lib/staff/http"
import { listRows } from "../../../../../lib/staff/order-views"
import { dispatchDeliveryWorkflow } from "../../../../../workflows/delivery/dispatch"

export async function GET(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) {
  const hold = await orderDelivery(req.scope, req.params.id)
  const available = hold
    ? await availableWindows(req.scope, hold.zip, hold.cart_id)
    : null
  const { result } = await getOrdersListWorkflow(req.scope).run({ input: { fields: ["id", "fulfillment_status"], variables: { filters: { id: req.params.id }, take: 1 } } })
  // The workflow computes this status; its OrderDTO declaration omits the computed fields.
  const order = listRows<{ fulfillment_status?: string }>(result)[0]
  const attentionReason = hold?.attention_reason ?? (await orderDeliveryAttention(req.scope, req.params.id))
  res.json({
    fulfillment_status: order?.fulfillment_status ?? null,
    needs_attention: !!hold?.needs_attention || !!attentionReason,
    delivery: publicHold(hold, true),
    active: !!hold && !hold.released_at,
    windows: (available?.windows ?? []).map(w => ({ start: w.start, end: w.end, day: w.day, label: w.label })),
    attention_reason: attentionReason,
  })
}
export async function POST(
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
) {
  const body = parseOrThrow(
    z
      .object({
        action: z.enum(["out", "delivered", "move"]),
        eta: z.string().datetime().nullable().optional(),
        start: z.string().datetime().optional(),
      })
      .strict(),
    req.body,
  )
  const { result } = await dispatchDeliveryWorkflow(req.scope).run({
    input: { ...body, order_id: req.params.id, actor: actorOf(req) },
  })
  res.json({ delivery: publicHold(result) })
}
