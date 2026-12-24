import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import type { ILockingModule } from "@medusajs/framework/types"
import { z } from "@medusajs/framework/zod"
import { loadCashAppConfig } from "../../../../../../modules/cashapp-payment/lib/config"
import { loadCashAppByPayment } from "../../../../../../modules/cashapp-payment/lib/load"
import { toAdminView } from "../../../../../../modules/cashapp-payment/lib/views"
import { captureCashAppPaymentWorkflow } from "../../../../../../modules/cashapp-payment/workflows/capture-cashapp-payment"
import { actorId } from "../../../helpers"
import { withPaymentCaptureLock } from "../../../../../../workflows/loyalty/order-payment-lock"

const CaptureBody = z.object({
  amount_received: z.union([z.string().max(20), z.number()]),
  cashapp_txn_id: z
    .string()
    .trim()
    .max(64)
    .regex(/^[A-Za-z0-9#_-]*$/, "Use letters, digits, # - or _ only")
    .optional(),
  note: z.string().trim().max(500).optional(),
})

// POST /admin/cashapp/payments/:id/capture
//   { amount_received: "54.98", cashapp_txn_id: "#D1234ABCD", note?: "..." }
//
// "Mark paid". The transaction id is required (non-empty after normalisation, enforced in the
// validate step) so one deposit confirms one order; a captured retry may omit it when the ledger
// row already holds one. Admin users only (default /admin authentication). The amount
// received must equal the payment amount to the cent. Runs Medusa's capture
// workflow and writes the audit record. Idempotent: an already captured
// payment returns { already_captured: true } and changes nothing. A lock per
// payment serializes double clicks.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const actor = actorId(req)
  const parsed = CaptureBody.safeParse(req.body)
  if (!parsed.success) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      parsed.error.issues[0]?.message ?? "Invalid request"
    )
  }
  const paymentId = req.params.id
  const locking: ILockingModule = req.scope.resolve(Modules.LOCKING)

  const result = await withPaymentCaptureLock(req.scope, paymentId, () => locking.execute(
    `cashapp-payment:${paymentId}`,
    async () => {
      const { result } = await captureCashAppPaymentWorkflow(req.scope).run({
        input: {
          payment_id: paymentId,
          amount_received: String(parsed.data.amount_received),
          cashapp_txn_id: parsed.data.cashapp_txn_id || null,
          note: parsed.data.note || null,
          actor_id: actor,
        },
      })
      return result
    },
    { timeout: 15, expire: 120 }
  ), true)

  const loaded = await loadCashAppByPayment(req.scope, paymentId)
  res.json({
    already_captured: result.already_captured,
    payment: toAdminView(loaded, loadCashAppConfig(process.env), new Date()),
  })
}
