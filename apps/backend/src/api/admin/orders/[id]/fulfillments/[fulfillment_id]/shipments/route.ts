import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { POST as createShipment } from "@medusajs/medusa/api/admin/orders/[id]/fulfillments/[fulfillment_id]/shipments/route"
import { withOrderLock } from "../../../../../../../lib/staff/order-actions"
import { assertPaidForFulfillment } from "../../../../../../../modules/cashapp-payment/lib/fulfillment-guard"

// The core admin and Order tools share the same critical section as window moves.
// The payment is checked again here, under the lock, even though src/api/middlewares.ts
// already guards this path: marking a fulfillment shipped needs a captured payment.
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  return withOrderLock(req.scope, req.params.id, async () => {
    await assertPaidForFulfillment(req.scope, req.params.id)
    return createShipment(req as any, res)
  })
}
