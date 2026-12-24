import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../../../../lib/affiliate/http"
import { orderIdOfPayment } from "../../../../../../../lib/loyalty/earning"
import { recordRefundAllocationWorkflow } from "../../../../../../../workflows/loyalty/refund-payment"

const cents = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const Body = z.object({ items_cents: cents, shipping_cents: cents, tax_cents: cents,
  return_links: z.array(z.object({ return_item_id: z.string().trim().min(1).max(128), amount_cents: cents.min(1) }).strict()).max(1000),
}).strict()

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const allocation = parseOrThrow(Body, req.body)
  const orderId = await orderIdOfPayment(req.scope, req.params.id)
  if (!orderId) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Payment order not found")
  const { result } = await recordRefundAllocationWorkflow(req.scope).run({ input: {
    order_id: orderId, payment_id: req.params.id, refund_id: req.params.refundId,
    allocation,
  } })
  res.json(result)
}
