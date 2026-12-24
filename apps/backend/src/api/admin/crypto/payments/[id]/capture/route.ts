import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { captureOneCryptoPayment } from "../../../../../../modules/crypto-payment/lib/capture-container"

// POST /admin/crypto/payments/:id/capture
//
// "Capture now" for one crypto payment whose transfer the SERVER has verified on-chain (the signed verification in the
// session). The automatic capture (order.placed subscriber, job every 2 minutes) already does this; this is the staff retry
// for a payment that sits "verified, not captured". It captures the payment amount in full (the order total, never the
// dust-offset coin amount) under the same cross-process lock as the automatic path, once. A payment the server has not
// verified is refused: staff cannot mark crypto paid on their word. Needs payments.mark_paid (the /admin/crypto/* write rule).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const outcome = await captureOneCryptoPayment(req.scope as never, req.params.id)
  if (outcome === "not_due") {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "This crypto payment cannot be captured: the transfer is not verified on-chain yet, or the payment is canceled, or the order is canceled."
    )
  }
  if (outcome === "locked") {
    throw new MedusaError(MedusaError.Types.CONFLICT, "Another capture of this payment is running. Check again in a moment.")
  }
  res.json({ payment_id: req.params.id, outcome })
}
