import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import { ChainId, CHAINS, getToken } from "../../lib/chains"
import { loadCryptoConfig } from "../../lib/config"
import { normalizeTxHash } from "../../lib/validation"
import { ExplorerError, RejectCode, verifyTransaction } from "../../lib/verify"
import { acceptanceWindow, SessionTx } from "../../lib/session"
import type { LoadedCryptoSession } from "./load-crypto-session"

export type VerifyFailureState =
  | "invalid"
  | "expired"
  | "already_verified"
  | "awaiting"
  | "rejected"
  | "unavailable"

export type VerifyCryptoTxResult =
  /**
   * `hash` is the normalized hash, set whenever the input was a valid hash
   * (always for "awaiting", so the hash can be reserved).
   */
  | { ok: false; state: VerifyFailureState; message: string; code?: RejectCode; hash?: string }
  | { ok: true; state: "pending" | "confirmed"; tx: SessionTx }

export type VerifyCryptoTxInput = {
  session: LoadedCryptoSession
  chain: ChainId
  tx_hash: string
}

const fail = (
  state: VerifyFailureState,
  message: string,
  code?: RejectCode,
  hash?: string
): VerifyCryptoTxResult => ({
  ok: false,
  state,
  message,
  ...(code ? { code } : {}),
  ...(hash ? { hash } : {}),
})

export async function runVerifyCryptoTx(
  input: VerifyCryptoTxInput,
  deps: { fetchFn?: typeof fetch; now?: number } = {}
): Promise<VerifyCryptoTxResult> {
  const { session, chain } = input
  const data = session.data

  if (chain !== data.chain) {
    return fail("invalid", `This payment expects a transaction on ${CHAINS[data.chain].label}.`)
  }
  const normalized = normalizeTxHash(data.chain, input.tx_hash)
  if (!normalized) {
    return fail("invalid", "That is not a valid transaction hash.")
  }
  const hash = normalized
  const failH = (state: VerifyFailureState, message: string, code?: RejectCode) =>
    fail(state, message, code, hash)

  const existing = data.tx
  if (existing?.status === "confirmed") {
    return existing.hash === hash
      ? { ok: true, state: "confirmed", tx: existing }
      : failH("already_verified", "A payment has already been verified for this order.")
  }
  if (existing && existing.hash !== hash) {
    // A mined transfer of the exact amount is already waiting for
    // confirmations: another hash must not replace (and unreserve) it.
    return failH("already_verified", "A payment for this order is already on-chain and being confirmed.")
  }
  const config = loadCryptoConfig(process.env)
  // The deadline stored with the quote, never today's config (a later config
  // change must not reopen a quote whose amount was released).
  const window = acceptanceWindow(data)
  if (!window) {
    return failH("invalid", "The crypto payment session has no valid quote; start the payment again.")
  }
  const now = deps.now ?? Date.now()
  const token = getToken(data.chain, data.token)
  const wallet = config.wallets[data.chain]
  // The address in the stored quote must still be the configured wallet.
  if (!token || !wallet || wallet !== data.address) {
    return failH("unavailable", "Crypto payment is temporarily unavailable.")
  }

  try {
    const result = await verifyTransaction({
      config,
      chain: data.chain,
      token,
      txHash: hash,
      address: wallet,
      expectedUnits: BigInt(data.amount),
      // Judged by block time: a payment mined before expiry (plus grace) counts
      // even when it is checked later; one mined before the quote never does.
      window,
      requiredConfirmations: data.required_confirmations,
      fetchFn: deps.fetchFn,
      now,
    })

    if (result.state === "not_found") {
      if (now > window.notAfter) {
        // Whatever block it lands in now will be after the window.
        return failH(
          "expired",
          "This payment quote has expired. Request a new quote and try again."
        )
      }
      return {
        ok: false,
        state: "awaiting",
        message: "The transaction was not found on-chain yet. It can take a minute to appear.",
        hash,
      }
    }
    if (result.state === "rejected") {
      return failH("rejected", result.message, result.code)
    }
    return {
      ok: true,
      state: result.state,
      tx: {
        hash,
        chain: data.chain,
        status: result.state,
        confirmations: result.confirmations,
        required: result.required,
        received: result.received.toString(),
        block_time: result.blockTime === null ? null : new Date(result.blockTime).toISOString(),
      },
    }
  } catch (error) {
    if (error instanceof ExplorerError) {
      return failH("unavailable", "The blockchain explorer is unavailable. Please try again shortly.")
    }
    throw error
  }
}

export const verifyCryptoTxStep = createStep(
  "verify-crypto-tx",
  async (input: VerifyCryptoTxInput) => new StepResponse(await runVerifyCryptoTx(input))
)
