import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import type { IPaymentModuleService } from "@medusajs/framework/types"
import { loadCryptoConfig } from "../../../../../modules/crypto-payment/lib/config"
import { publicSessionData } from "../../../../../modules/crypto-payment/lib/public-view"
import { hasValidVerification } from "../../../../../modules/crypto-payment/lib/session"

// GET /store/crypto/payment-sessions/:id
// Current quote and verification state of a crypto payment session. Returns an
// allow-list of the session data (lib/public-view.ts), never the raw data.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const paymentModule: IPaymentModuleService = req.scope.resolve(Modules.PAYMENT)
  const session = await paymentModule.retrievePaymentSession(req.params.id, {
    select: ["id", "provider_id", "status", "data", "authorized_at"],
  })
  if (!session.provider_id.startsWith("pp_crypto_")) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "This payment session does not use crypto payment"
    )
  }

  const data = session.data as Record<string, unknown>
  const config = loadCryptoConfig(process.env)
  res.json({
    payment_session: {
      id: session.id,
      status: session.status,
      authorized: Boolean(session.authorized_at),
      verified: hasValidVerification(data, config.signingSecret),
      data: publicSessionData(data),
    },
  })
}
