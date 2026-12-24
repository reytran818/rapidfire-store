import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { HttpTypes } from "@medusajs/framework/types"
import { POST as cancelOrder } from "@medusajs/medusa/api/admin/orders/[id]/cancel/route"
import { withOrderPaymentLocks } from "../../../../../workflows/loyalty/order-payment-lock"
import { assertOrderCancellationSafe } from "../../../../../workflows/loyalty/refund-payment"

// Hold the capture and refund boundary through the final money read and native cancellation.
export async function POST(req: AuthenticatedMedusaRequest<{}, HttpTypes.AdminGetOrderParams>, res: MedusaResponse<HttpTypes.AdminOrderResponse>) {
  return withOrderPaymentLocks(req.scope, req.params.id, async (paymentIds) => {
    await assertOrderCancellationSafe(req.scope, req.params.id, paymentIds)
    return cancelOrder(req, res)
  })
}
