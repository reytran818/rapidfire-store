import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { refetchPayment } from "@medusajs/medusa/api/admin/payments/helpers"
import { orderIdOfPayment } from "../../../../../lib/loyalty/earning"
import type { AllocatedRefundInput } from "../../../../../lib/loyalty/refund"
import { allocatedRefundPaymentWorkflow } from "../../../../../workflows/loyalty/refund-payment"

// Overrides core's route while keeping its auth, validator, staff permission and response contract.
export async function POST(req: AuthenticatedMedusaRequest<Omit<AllocatedRefundInput, "payment_id" | "created_by">>, res: MedusaResponse) {
  const operationKey = req.headers["idempotency-key"]
  if (typeof operationKey !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(operationKey)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "A valid Idempotency-Key is required. Use the Refund allocation form.")
  }
  const orderId = await orderIdOfPayment(req.scope, req.params.id)
  if (!orderId) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Payment order not found")
  await allocatedRefundPaymentWorkflow(req.scope).run({ input: {
    ...req.validatedBody, operation_key: operationKey, payment_id: req.params.id, order_id: orderId, created_by: req.auth_context.actor_id,
  } })
  res.status(200).json({ payment: await refetchPayment(req.params.id, req.scope, req.queryConfig.fields) })
}
