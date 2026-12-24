import { MedusaError, Modules } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import type { IPaymentModuleService } from "@medusajs/framework/types"
import type { ChainId } from "../../lib/chains"
import { loadCryptoConfig } from "../../lib/config"
import { signVerification } from "../../lib/signature"
import { claimFor, CryptoSessionData } from "../../lib/session"
import {
  findState,
  SessionStateLedger,
  SessionStateRow,
  SessionStateStatus,
  upsertState,
} from "../../lib/state"
import { CRYPTO_LEDGER_MODULE } from "../../ledger"
import type { LoadedCryptoSession } from "./load-crypto-session"
import type { ReserveCryptoTxResult } from "./reserve-crypto-tx"
import type { VerifyCryptoTxResult } from "./verify-crypto-tx"

export type SubmitCryptoTxState =
  | "confirmed"
  | "pending_confirmation"
  | "awaiting"
  | "rejected"
  | "duplicate"
  | "expired"
  | "invalid"
  | "already_verified"
  | "unavailable"

export type SubmitCryptoTxResult = {
  state: SubmitCryptoTxState
  message?: string
  code?: string
  data: CryptoSessionData
}

export type AttachCryptoTxInput = {
  session: LoadedCryptoSession
  verification: VerifyCryptoTxResult
  reservation: ReserveCryptoTxResult
  /** The hash and chain the customer submitted. */
  submitted?: { chain: ChainId; tx_hash: string }
}

export const DUPLICATE_MESSAGE = "This transaction has already been used for another payment."

/**
 * Shown when another session reserved the same unmined hash first. Neutral on
 * purpose: the real payer gets the order once the transfer is mined (the exact
 * amount decides), so this is not an error for them.
 */
export const CONTESTED_MESSAGE =
  "We'll confirm this payment once the transaction is on-chain. You can leave this page: " +
  "your order is placed automatically when it confirms."

export type AttachDeps = {
  /** Persists the session's new data (only called when something changed). */
  saveSessionData(data: CryptoSessionData): Promise<void>
  state: SessionStateLedger
  signingSecret?: string
  now: number
}

/**
 * Applies a verification result to the session and its server-side state
 * row. Writes nothing when nothing changed (a re-check of a hash that is
 * still not on-chain must not touch the session). Returns whether the session
 * data was written, so the workflow step can compensate.
 */
export async function runAttachCryptoTx(
  input: AttachCryptoTxInput,
  deps: AttachDeps
): Promise<{ result: SubmitCryptoTxResult; sessionChanged: boolean }> {
  const { session, verification, reservation } = input
  const data = session.data
  const nowIso = new Date(deps.now).toISOString()
  const hash = verification.ok ? verification.tx.hash : verification.hash
  const tracked =
    data.tx && data.tx.status !== "confirmed" ? data.tx.hash : data.pending_tx?.hash ?? null

  let row: SessionStateRow | null | undefined
  const currentRow = async () => (row === undefined ? (row = await findState(deps.state, session.id)) : row)
  const setState = async (patch: Partial<SessionStateRow>) => {
    const existing = await currentRow()
    const changed =
      !existing ||
      Object.entries(patch).some(([key, value]) => {
        const before = (existing as Record<string, unknown>)[key]
        const norm = (v: unknown) => (v instanceof Date ? v.toISOString() : v ?? null)
        return norm(before) !== norm(value)
      })
    if (changed) {
      row = await upsertState(deps.state, session.id, patch, existing)
    }
  }
  const trackPatch = (status: SessionStateStatus): Partial<SessionStateRow> => ({
    status,
    chain: data.chain,
    tx_hash: hash ?? null,
    amount: data.amount,
    ...(session.payment_collection_id ? { payment_collection_id: session.payment_collection_id } : {}),
  })
  const firstSubmitted = async () => (await currentRow())?.first_submitted_at ?? nowIso

  let sessionChanged = false
  const save = async (next: CryptoSessionData) => {
    await deps.saveSessionData(next)
    sessionChanged = true
  }

  /** The tracked hash can never pay this session: stop tracking it. */
  const closeTracked = async (reason: string): Promise<CryptoSessionData> => {
    if (!hash || hash !== tracked) {
      return data
    }
    const next: CryptoSessionData = { ...data }
    if (next.pending_tx?.hash === hash) {
      next.pending_tx = null
    }
    if (next.tx && next.tx.hash === hash && next.tx.status !== "confirmed") {
      next.tx = null
    }
    await save(next)
    await setState({ status: "closed", last_error: reason })
    return next
  }

  if (!reservation.reserved && reservation.reason === "duplicate") {
    const next = verification.ok ? await closeTracked(DUPLICATE_MESSAGE) : data
    return {
      result: { state: "duplicate", message: DUPLICATE_MESSAGE, data: next },
      sessionChanged,
    }
  }

  if (!verification.ok) {
    const contested = !reservation.reserved && reservation.reason === "contested"
    if (verification.state === "awaiting" && hash && (reservation.reserved || contested)) {
      // Not on-chain yet. Keep the hash on the session (reserved for it, or,
      // when contested, unreserved) so the background job re-checks it if the
      // customer leaves before it confirms.
      let next = data
      // (A hash already stored as a mined `tx` that is briefly not found, e.g.
      // after a reorg, stays as it is.)
      if (data.tx?.hash !== hash) {
        const first = await firstSubmitted()
        if (data.pending_tx?.hash !== hash || data.pending_tx?.chain !== data.chain) {
          next = { ...data, pending_tx: { hash, chain: data.chain, submitted_at: nowIso } }
          await save(next)
        }
        await setState({ ...trackPatch("awaiting"), first_submitted_at: first })
      }
      return {
        result: {
          state: "awaiting",
          message: contested ? CONTESTED_MESSAGE : verification.message,
          ...(verification.code ? { code: verification.code } : {}),
          data: next,
        },
        sessionChanged,
      }
    }
    let next = data
    if (verification.state === "rejected" || verification.state === "expired") {
      next = await closeTracked(verification.message)
    }
    return {
      result: {
        state: verification.state,
        message: verification.message,
        ...(verification.code ? { code: verification.code } : {}),
        data: next,
      },
      sessionChanged,
    }
  }

  if (!reservation.reserved) {
    return { result: { state: "duplicate", message: DUPLICATE_MESSAGE, data }, sessionChanged }
  }

  const { tx } = verification
  const alreadyVerified =
    data.tx?.hash === tx.hash && data.tx.status === "confirmed" && Boolean(data.verification)
  let next: CryptoSessionData = data
  if (!alreadyVerified) {
    if (tx.status === "confirmed" && !deps.signingSecret) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Crypto payments are not configured on this store"
      )
    }
    next = { ...data, tx, pending_tx: null, verification: null }
    if (tx.status === "confirmed") {
      next.verification = {
        signature: signVerification(deps.signingSecret as string, claimFor(next, tx.hash)),
        verified_at: nowIso,
      }
    }
    const unchanged =
      tx.status !== "confirmed" &&
      !data.pending_tx &&
      data.tx?.hash === tx.hash &&
      data.tx.status === tx.status &&
      data.tx.confirmations === tx.confirmations
    if (unchanged) {
      next = data
    } else {
      await save(next)
    }
  }

  const verified = tx.status === "confirmed"
  const existing = await currentRow()
  await setState({
    ...trackPatch(verified ? "verified" : "confirming"),
    first_submitted_at: await firstSubmitted(),
    ...(verified ? { verified_at: existing?.verified_at ?? nowIso } : {}),
  })

  return {
    result: { state: verified ? "confirmed" : "pending_confirmation", data: next },
    sessionChanged,
  }
}

type AttachCompensation = { session?: LoadedCryptoSession }

export const attachCryptoTxStep = createStep<
  AttachCryptoTxInput,
  SubmitCryptoTxResult,
  AttachCompensation
>(
  "attach-crypto-tx",
  async (input: AttachCryptoTxInput, { container }) => {
    const { session } = input
    const paymentModule: IPaymentModuleService = container.resolve(Modules.PAYMENT)
    const ledger = container.resolve(CRYPTO_LEDGER_MODULE) as unknown as SessionStateLedger
    const config = loadCryptoConfig(process.env)
    const { result, sessionChanged } = await runAttachCryptoTx(input, {
      state: ledger,
      signingSecret: config.signingSecret,
      now: Date.now(),
      saveSessionData: async (data) => {
        await paymentModule.updatePaymentSession({
          id: session.id,
          data: data as unknown as Record<string, unknown>,
          amount: session.amount,
          currency_code: session.currency_code,
        })
      },
    })
    return new StepResponse<SubmitCryptoTxResult, AttachCompensation>(
      result,
      sessionChanged ? { session } : {}
    )
  },
  async (compensation, { container }) => {
    const session = compensation?.session
    if (!session) {
      return
    }
    const paymentModule: IPaymentModuleService = container.resolve(Modules.PAYMENT)
    await paymentModule.updatePaymentSession({
      id: session.id,
      data: session.data as unknown as Record<string, unknown>,
      amount: session.amount,
      currency_code: session.currency_code,
    })
  }
)
