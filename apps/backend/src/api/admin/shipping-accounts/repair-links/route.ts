import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { annotateAudit } from "../../../../lib/staff/gate"
import { parseOrThrow } from "../../../../lib/staff/http"
import { repairShippingLinks } from "../../../../lib/shipping-accounts/service"

// Re-derive the order and customer links from the assignment rows (the source of truth) and clear the "links pending"
// markers. Idempotent. With an order id: that order's links (and its pending rows); without: every pending row.
// A failure answers with a fixed code and leaves the markers in place.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(z.object({ order_id: z.string().regex(/^order_[A-Za-z0-9]+$/).optional() }).strict(), req.body ?? {})
  const result = await repairShippingLinks(req.scope, body.order_id ? { order_ids: [body.order_id] } : null)
  annotateAudit(res, {
    targetType: body.order_id ? "order" : "shipping-account",
    targetId: body.order_id ?? "all",
    summary: `links repaired: created ${result.created}, removed ${result.dismissed}, cleared ${result.cleared}`,
  })
  res.json({ repaired: result })
}
