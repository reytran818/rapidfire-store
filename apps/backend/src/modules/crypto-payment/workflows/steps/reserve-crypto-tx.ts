import { Modules } from "@medusajs/framework/utils"
import { StepResponse, createStep } from "@medusajs/framework/workflows-sdk"
import type { IPaymentModuleService } from "@medusajs/framework/types"
import { CRYPTO_LEDGER_MODULE } from "../../ledger"
import type CryptoLedgerModuleService from "../../ledger/service"
import { decideReservation } from "../../lib/duplicate"
import type { LoadedCryptoSession } from "./load-crypto-session"
import type { VerifyCryptoTxResult } from "./verify-crypto-tx"

export type ReserveCryptoTxResult =
  | { reserved: true }
  /**
   * "contested": the hash is reserved by another session and nobody has seen
   * it mined yet. The caller keeps it on this session (unreserved) so it is
   * re-checked; once mined, the exact amount decides (see decideReservation).
   */
  | { reserved: false; reason: "not_verified" | "duplicate" | "contested" }

type LedgerRow = {
  id: string
  chain: string
  tx_hash: string
  payment_session_id: string
  token: string
  address: string
  expected_amount: string
  received_amount: string | null
  status: "pending" | "confirmed"
}

export type Compensation = {
  created_id?: string
  /** The row as it was before this session took it over or displaced it. */
  taken_over?: Omit<LedgerRow, "chain" | "tx_hash">
  /** Rows of this session's earlier, unconfirmed hashes that were dropped. */
  dropped?: LedgerRow[]
}

export type ReserveCryptoTxInput = {
  session: LoadedCryptoSession
  verification: VerifyCryptoTxResult
}

/** The slice of the ledger and payment services the reservation needs. */
export type ReservationDeps = {
  ledger: {
    listCryptoUsedTxes(filter: Record<string, unknown>): Promise<LedgerRow[]>
    createCryptoUsedTxes(data: Record<string, unknown>): Promise<{ id: string }>
    updateCryptoUsedTxes(data: Record<string, unknown>): Promise<unknown>
    deleteCryptoUsedTxes(ids: string | string[]): Promise<unknown>
  }
  sessionExists(id: string): Promise<boolean>
}

/**
 * Reserves a transaction hash for one payment session in the ledger. Applies
 * to verified transactions and to hashes that are not mined yet ("awaiting"),
 * so a hash a customer submitted early cannot be claimed by another session
 * while it waits for a block. See decideReservation for the rules.
 */
export async function runReserveCryptoTx(
  input: ReserveCryptoTxInput,
  deps: ReservationDeps
): Promise<{ result: ReserveCryptoTxResult; compensation: Compensation }> {
  const { session, verification } = input
  const compensation: Compensation = {}

  let claim: { hash: string; status: "pending" | "confirmed"; received: string | null }
  if (verification.ok) {
    claim = {
      hash: verification.tx.hash,
      status: verification.tx.status,
      received: verification.tx.received,
    }
  } else if (verification.state === "awaiting" && verification.hash) {
    claim = { hash: verification.hash, status: "pending", received: null }
  } else {
    return { result: { reserved: false, reason: "not_verified" }, compensation }
  }

  const { ledger } = deps
  const chain = session.data.chain
  const row = {
    chain,
    tx_hash: claim.hash,
    payment_session_id: session.id,
    token: session.data.token,
    address: session.data.address,
    expected_amount: session.data.amount,
    received_amount: claim.received,
    status: claim.status,
  }

  // Two attempts: the second covers losing a race on the unique index.
  for (let attempt = 0; attempt < 2; attempt++) {
    const [existing = null] = await ledger.listCryptoUsedTxes({ chain, tx_hash: claim.hash })
    const decision = decideReservation({
      existing,
      sessionId: session.id,
      sessionAmount: session.data.amount,
      ownerSessionExists: existing ? await deps.sessionExists(existing.payment_session_id) : false,
      verifiedAmount: claim.received,
    })

    if (decision === "duplicate" || decision === "contested") {
      return { result: { reserved: false, reason: decision }, compensation }
    }

    try {
      if (decision === "create") {
        const created = await ledger.createCryptoUsedTxes(row)
        compensation.created_id = created.id
      } else if (existing) {
        if (decision === "takeover" || decision === "displace") {
          compensation.taken_over = {
            id: existing.id,
            payment_session_id: existing.payment_session_id,
            token: existing.token,
            address: existing.address,
            expected_amount: existing.expected_amount,
            received_amount: existing.received_amount,
            status: existing.status,
          }
        }
        // An unmined re-check by the holder changes nothing (and must not
        // erase what an earlier check saw on-chain).
        if (!(decision === "reuse" && claim.received === null)) {
          await ledger.updateCryptoUsedTxes({ id: existing.id, ...row })
        }
      }
    } catch (error) {
      if (attempt === 0) {
        continue
      }
      throw error
    }

    // A session only ever holds one transaction: drop reservations for any
    // earlier hash it had submitted but not yet confirmed.
    const stale = await ledger.listCryptoUsedTxes({
      payment_session_id: session.id,
      status: "pending",
    })
    const dropped = stale.filter((r) => r.tx_hash !== claim.hash)
    if (dropped.length) {
      await ledger.deleteCryptoUsedTxes(dropped.map((r) => r.id))
      compensation.dropped = dropped
    }
    return { result: { reserved: true }, compensation }
  }
  return { result: { reserved: false, reason: "duplicate" }, compensation }
}

export const reserveCryptoTxStep = createStep(
  "reserve-crypto-tx",
  async (input: ReserveCryptoTxInput, { container }) => {
    const ledger: CryptoLedgerModuleService = container.resolve(CRYPTO_LEDGER_MODULE)
    const paymentModule: IPaymentModuleService = container.resolve(Modules.PAYMENT)
    const { result, compensation } = await runReserveCryptoTx(input, {
      ledger: ledger as unknown as ReservationDeps["ledger"],
      sessionExists: async (id) => (await paymentModule.listPaymentSessions({ id: [id] })).length > 0,
    })
    return new StepResponse<ReserveCryptoTxResult, Compensation>(result, compensation)
  },
  async (compensation, { container }) => {
    if (!compensation) {
      return
    }
    const ledger: CryptoLedgerModuleService = container.resolve(CRYPTO_LEDGER_MODULE)
    if (compensation.created_id) {
      await ledger.deleteCryptoUsedTxes(compensation.created_id)
    }
    if (compensation.taken_over) {
      await ledger.updateCryptoUsedTxes(compensation.taken_over)
    }
    if (compensation.dropped?.length) {
      await ledger.createCryptoUsedTxes(
        compensation.dropped.map(({ id: _id, ...rest }) => rest) as unknown as Record<string, unknown>
      )
    }
  }
)
