import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../../../lib/affiliate/http"
import { orderIdOfPayment } from "../../../../../../lib/loyalty/earning"
import { annotateAudit } from "../../../../../../lib/staff/gate"
import { clearUnconfirmedRefundWorkflow } from "../../../../../../workflows/loyalty/refund-payment"

const Body = z.object({ note: z.string().trim().min(5, "Say why, after checking the gateway").max(500) }).strict()

// Same permission as issuing a refund (payments.refund, route-policy). Check the gateway before using it.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { note } = parseOrThrow(Body, req.body)
  const orderId = await orderIdOfPayment(req.scope, req.params.id)
  if (!orderId) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Payment order not found")
  const { result } = await clearUnconfirmedRefundWorkflow(req.scope).run({ input: {
    order_id: orderId, payment_id: req.params.id, cleared_by: req.auth_context.actor_id, note,
  } })
  annotateAudit(res, { action: "payments.refund_unconfirmed_cleared", targetType: "payment", targetId: req.params.id,
    summary: `Cleared ${result.cleared} and adopted ${result.adopted} unconfirmed refund(s)`,
    changes: { cleared: result.cleared, adopted: result.adopted } })
  res.status(200).json({ cleared: result.cleared, adopted: result.adopted })
}
