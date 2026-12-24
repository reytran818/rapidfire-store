import { withDeliveryPayment } from "../../../../../../lib/delivery/routes"
import { FixedWindowLimiter } from "../../../../../../lib/rate-limit"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import {
  CHAIN_IDS,
  ChainId,
} from "../../../../../../modules/crypto-payment/lib/chains"
import { publicSessionData } from "../../../../../../modules/crypto-payment/lib/public-view"
import { submitCryptoTxWorkflow } from "../../../../../../modules/crypto-payment/workflows/submit-crypto-tx"
import type { SubmitCryptoTxState } from "../../../../../../modules/crypto-payment/workflows/steps/attach-crypto-tx"

const SubmitTxBody = z.object({
  tx_hash: z.string().min(64).max(80),
  chain: z.enum(CHAIN_IDS as [ChainId, ...ChainId[]]),
})

const STATUS_BY_STATE: Record<SubmitCryptoTxState, number> = {
  confirmed: 200,
  pending_confirmation: 200,
  awaiting: 202,
  rejected: 422,
  invalid: 400,
  duplicate: 409,
  already_verified: 409,
  expired: 409,
  unavailable: 503,
}

// Each attempt calls the block explorer, so attempts per session are spaced out.
const MIN_INTERVAL_MS = 3_000
const attempts = new FixedWindowLimiter(
  MIN_INTERVAL_MS,
  1,
  5_000,
  "crypto-submit-session",
)

// POST /store/crypto/payment-sessions/:id/submit-tx  { tx_hash, chain }
//
// Verifies the transaction on-chain (exact quoted amount, mined inside the
// quote's stored window, by block time), refuses hashes already used by
// another payment, and records the result on the session. A hash another
// session reserved before anyone saw it mined is kept on this session too and
// answered with a neutral "awaiting": once mined, the exact amount decides who
// it pays. At most 3 distinct hashes per session (5 per cart). Call it again
// with the same hash while `state` is "pending_confirmation" or "awaiting";
// once `state` is "confirmed" the cart can be completed with
// POST /store/carts/:id/complete (the background job does it if the customer
// leaves).
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const parsed = SubmitTxBody.safeParse(req.body)
  if (!parsed.success) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Body must include a transaction hash (tx_hash) and a supported chain",
    )
  }

  if (!(await attempts.hit(req.params.id)).allowed) {
    res.status(429).json({
      type: "too_many_requests",
      message: "Please wait a few seconds before checking again.",
    })
    return
  }

  return withDeliveryPayment(req, "submission", async () => {
    const { result } = await submitCryptoTxWorkflow(req.scope).run({
      input: {
        payment_session_id: req.params.id,
        chain: parsed.data.chain,
        tx_hash: parsed.data.tx_hash,
      },
    })

    res.status(STATUS_BY_STATE[result.state]).json({
      state: result.state,
      ...(result.message ? { message: result.message } : {}),
      ...(result.code ? { code: result.code } : {}),
      payment_session: {
        id: req.params.id,
        data: publicSessionData(result.data),
      },
    })
  })
}
