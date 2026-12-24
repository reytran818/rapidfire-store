import { MedusaError, Modules } from "@medusajs/framework/utils"
import {
  StepResponse,
  WorkflowResponse,
  createStep,
  createWorkflow,
  transform,
} from "@medusajs/framework/workflows-sdk"
import type { IPaymentModuleService } from "@medusajs/framework/types"
import { ChainId } from "../lib/chains"
import { acceptanceWindow, CryptoSessionData } from "../lib/session"
import { loadCryptoSessionStep, LoadedCryptoSession } from "./steps/load-crypto-session"

export const requoteCryptoSessionWorkflowId = "requote-crypto-session"

export type RequoteCryptoSessionInput = {
  payment_session_id: string
  /** Omit both to refresh the current chain/token (e.g. after expiry). */
  chain?: ChainId
  token?: string
}

type RequoteStepInput = {
  session: LoadedCryptoSession
  chain?: ChainId
  token?: string
}

const requoteCryptoSessionStep = createStep(
  "requote-crypto-session",
  async (input: RequoteStepInput, { container }) => {
    const { session } = input
    // A submitted hash binds the session to its quote. One that never reached
    // the chain stops blocking a new quote once it could no longer be accepted.
    const window = acceptanceWindow(session.data)
    const pendingStillPayable =
      Boolean(session.data.pending_tx) && (!window || Date.now() <= window.notAfter)
    if (session.data.tx || pendingStillPayable) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "A transaction was already submitted for this payment; the quote can no longer change"
      )
    }
    const paymentModule: IPaymentModuleService = container.resolve(Modules.PAYMENT)
    const updated = await paymentModule.updatePaymentSession({
      id: session.id,
      // `requote` forces the provider to build a fresh quote.
      data: {
        session_id: session.id,
        chain: input.chain ?? session.data.chain,
        token: input.token ?? session.data.token,
        requote: true,
      },
      amount: session.amount,
      currency_code: session.currency_code,
    })
    return new StepResponse(updated.data as unknown as CryptoSessionData, { session })
  },
  async (compensation, { container }) => {
    if (!compensation) {
      return
    }
    const { session } = compensation
    const paymentModule: IPaymentModuleService = container.resolve(Modules.PAYMENT)
    await paymentModule.updatePaymentSession({
      id: session.id,
      data: session.data as unknown as Record<string, unknown>,
      amount: session.amount,
      currency_code: session.currency_code,
    })
  }
)

export const requoteCryptoSessionWorkflow = createWorkflow(
  requoteCryptoSessionWorkflowId,
  (input: RequoteCryptoSessionInput) => {
    const session = loadCryptoSessionStep({ payment_session_id: input.payment_session_id })
    const stepInput = transform({ session, input }, (data) => ({
      session: data.session,
      chain: data.input.chain,
      token: data.input.token,
    }))
    const quote = requoteCryptoSessionStep(stepInput)
    return new WorkflowResponse(quote)
  }
)
