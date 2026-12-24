import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { assertCryptoPaymentsEnabled } from "../../../../../../lib/crypto-payments"
import { MedusaError } from "@medusajs/framework/utils"
import { withDeliveryPayment } from "../../../../../../lib/delivery/routes"
import { z } from "@medusajs/framework/zod"
import {
  CHAIN_IDS,
  ChainId,
} from "../../../../../../modules/crypto-payment/lib/chains"
import { publicSessionData } from "../../../../../../modules/crypto-payment/lib/public-view"
import { requoteCryptoSessionWorkflow } from "../../../../../../modules/crypto-payment/workflows/requote-crypto-session"

const SelectBody = z
  .object({
    chain: z.enum(CHAIN_IDS as [ChainId, ...ChainId[]]).optional(),
    token: z.enum(["btc", "eth", "pol", "usdc", "usdt"]).optional(),
  })
  .refine((body) => (body.chain === undefined) === (body.token === undefined), {
    message: "chain and token must be provided together",
  })

// POST /store/crypto/payment-sessions/:id/select  { chain, token }
// Switches the session to another chain/token, or with an empty body refreshes
// the current quote. Each quote has a unique exact amount (order total plus a
// small random "dust" offset). For the same cart total and token the amount
// already shown is kept (stablecoins get a new expiry; native coins are
// re-priced only once the old quote expired), so a customer who already sent
// it is not stranded. Refused while a submitted transaction can still pay.
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  assertCryptoPaymentsEnabled()
  const parsed = SelectBody.safeParse(req.body ?? {})
  if (!parsed.success) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Provide both chain and token, or neither to refresh the quote",
    )
  }

  return withDeliveryPayment(req, "session", async () => {
    const { result } = await requoteCryptoSessionWorkflow(req.scope).run({
      input: { payment_session_id: req.params.id, ...parsed.data },
    })

    res.json({
      payment_session: { id: req.params.id, data: publicSessionData(result) },
    })
  })
}
