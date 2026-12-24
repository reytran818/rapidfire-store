import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import type { ILockingModule } from "@medusajs/framework/types"
import { z } from "@medusajs/framework/zod"
import { loadCashAppConfig } from "../../../../../../modules/cashapp-payment/lib/config"
import { loadCashAppByPayment } from "../../../../../../modules/cashapp-payment/lib/load"
import { toAdminView } from "../../../../../../modules/cashapp-payment/lib/views"
import { cancelUnpaidCashAppOrderWorkflow } from "../../../../../../modules/cashapp-payment/workflows/cancel-unpaid-cashapp-order"
import { actorId } from "../../../helpers"

const CancelBody = z.object({ reason: z.string().trim().max(500).optional() }).optional()

// POST /admin/cashapp/payments/:id/cancel  { reason? }
//
// "Cancel unpaid": cancels the order through Medusa's cancelOrderWorkflow
// (payment canceled, stock reservations released). Refused once captured.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const actor = actorId(req)
  const parsed = CancelBody.safeParse(req.body ?? {})
  if (!parsed.success) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid request")
  }
  const paymentId = req.params.id
  const locking: ILockingModule = req.scope.resolve(Modules.LOCKING)
  const result = await locking.execute(
    `cashapp-payment:${paymentId}`,
    async () => {
      const { result } = await cancelUnpaidCashAppOrderWorkflow(req.scope).run({
        input: {
          payment_id: paymentId,
          actor_id: actor,
          reason: parsed.data?.reason || "Canceled as unpaid by staff",
        },
      })
      return result
    },
    { timeout: 15 }
  )
  const loaded = await loadCashAppByPayment(req.scope, paymentId)
  res.json({
    already_canceled: result.already_canceled,
    payment: toAdminView(loaded, loadCashAppConfig(process.env), new Date()),
  })
}
