import { WorkflowResponse, createWorkflow, transform } from "@medusajs/framework/workflows-sdk"
import { ChainId } from "../lib/chains"
import { attachCryptoTxStep } from "./steps/attach-crypto-tx"
import { loadCryptoSessionStep } from "./steps/load-crypto-session"
import { recordCryptoSubmissionStep } from "./steps/record-crypto-submission"
import { reserveCryptoTxStep } from "./steps/reserve-crypto-tx"
import { verifyCryptoTxStep } from "./steps/verify-crypto-tx"

export const submitCryptoTxWorkflowId = "submit-crypto-tx"

export type SubmitCryptoTxWorkflowInput = {
  payment_session_id: string
  chain: ChainId
  tx_hash: string
}

/**
 * Attaches a customer-supplied transaction hash to a crypto payment session:
 * load the session, apply the distinct-hash limit, verify the transaction
 * on-chain, reserve the hash so it can never pay for a second session, then
 * store the result (HMAC-signed once the required confirmations are reached)
 * in the session data and the server-side state row.
 */
export const submitCryptoTxWorkflow = createWorkflow(
  submitCryptoTxWorkflowId,
  (input: SubmitCryptoTxWorkflowInput) => {
    const session = loadCryptoSessionStep({ payment_session_id: input.payment_session_id })

    const recordInput = transform({ session, input }, (data) => ({
      session: data.session,
      chain: data.input.chain,
      tx_hash: data.input.tx_hash,
    }))
    recordCryptoSubmissionStep(recordInput)

    const verifyInput = transform({ session, input }, (data) => ({
      session: data.session,
      chain: data.input.chain,
      tx_hash: data.input.tx_hash,
    }))
    const verification = verifyCryptoTxStep(verifyInput)

    const reserveInput = transform({ session, verification }, (data) => data)
    const reservation = reserveCryptoTxStep(reserveInput)

    const attachInput = transform({ session, verification, reservation, input }, (data) => ({
      session: data.session,
      verification: data.verification,
      reservation: data.reservation,
      submitted: { chain: data.input.chain, tx_hash: data.input.tx_hash },
    }))
    const result = attachCryptoTxStep(attachInput)

    return new WorkflowResponse(result)
  }
)
