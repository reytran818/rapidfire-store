import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { CRYPTO_LEDGER_MODULE } from "../../ledger"
import type { ChainId } from "../../lib/chains"
import { recordSubmittedHash, SessionStateLedger, TOO_MANY_HASHES_MESSAGE } from "../../lib/state"
import { normalizeTxHash } from "../../lib/validation"
import type { LoadedCryptoSession } from "./load-crypto-session"

export type RecordCryptoSubmissionInput = {
  session: LoadedCryptoSession
  chain: ChainId
  tx_hash: string
}

/**
 * Rate limit before any explorer call: at most MAX_HASHES_PER_SESSION distinct
 * hashes per payment session and MAX_HASHES_PER_CART per cart (lib/state.ts).
 * A hash already recorded (a re-check, or the background job) passes without
 * a write. Invalid input is left to the verify step to reject.
 */
export const recordCryptoSubmissionStep = createStep(
  "record-crypto-submission",
  async (input: RecordCryptoSubmissionInput, { container }) => {
    const { session } = input
    if (input.chain !== session.data.chain) {
      return new StepResponse({ recorded: false })
    }
    const hash = normalizeTxHash(session.data.chain, input.tx_hash)
    if (!hash) {
      return new StepResponse({ recorded: false })
    }
    const ledger = container.resolve(CRYPTO_LEDGER_MODULE) as unknown as SessionStateLedger
    const collectionId = session.payment_collection_id ?? null

    let cartId: string | null = null
    if (collectionId) {
      try {
        const query = container.resolve(ContainerRegistrationKeys.QUERY)
        const { data } = await query.graph({
          entity: "payment_collection",
          fields: ["id", "cart.id"],
          filters: { id: collectionId },
        })
        cartId = (data[0] as { cart?: { id?: string } | null } | undefined)?.cart?.id ?? null
      } catch {
        cartId = null
      }
    }

    const check = await recordSubmittedHash(ledger, {
      sessionId: session.id,
      collectionId,
      cartId,
      hash,
    })
    if (!check.allowed) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, TOO_MANY_HASHES_MESSAGE)
    }
    return new StepResponse({ recorded: check.isNew })
  }
)
