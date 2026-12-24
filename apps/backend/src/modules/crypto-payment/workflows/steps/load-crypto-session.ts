import { MedusaError, Modules } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import type { IPaymentModuleService } from "@medusajs/framework/types"
import { CryptoSessionData } from "../../lib/session"

export type LoadedCryptoSession = {
  id: string
  provider_id: string
  payment_collection_id?: string | null
  amount: string
  currency_code: string
  data: CryptoSessionData
}

export type LoadCryptoSessionInput = { payment_session_id: string }

export const loadCryptoSessionStep = createStep(
  "load-crypto-session",
  async (input: LoadCryptoSessionInput, { container }) => {
    const paymentModule: IPaymentModuleService = container.resolve(Modules.PAYMENT)
    const session = await paymentModule.retrievePaymentSession(input.payment_session_id, {
      select: [
        "id",
        "provider_id",
        "payment_collection_id",
        "amount",
        "currency_code",
        "data",
        "authorized_at",
      ],
    })

    if (!session.provider_id.startsWith("pp_crypto_")) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "This payment session does not use crypto payment"
      )
    }
    if (session.authorized_at) {
      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        "This payment session has already been authorized"
      )
    }
    const data = session.data as unknown as CryptoSessionData | undefined
    if (!data || !data.chain || !data.token || !data.address || !data.amount) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "The crypto payment session has no quote; start the payment again"
      )
    }

    const loaded: LoadedCryptoSession = {
      id: session.id,
      provider_id: session.provider_id,
      payment_collection_id: session.payment_collection_id ?? null,
      amount: String(session.amount),
      currency_code: session.currency_code,
      data: { ...data, session_id: session.id },
    }
    return new StepResponse(loaded)
  }
)
