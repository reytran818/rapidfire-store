import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { isCryptoPaymentsEnabled } from "../../../../lib/crypto-payments"
import { getPaymentOptions, loadCryptoConfig } from "../../../../modules/crypto-payment/lib/config"

// GET /store/crypto/options
// The chain/token pairs crypto checkout currently accepts. Addresses are not
// included: they only appear in a payment session's quote.
export async function GET(_req: MedusaRequest, res: MedusaResponse) {
  res.json({ options: isCryptoPaymentsEnabled() ? getPaymentOptions(loadCryptoConfig(process.env)) : [] })
}
