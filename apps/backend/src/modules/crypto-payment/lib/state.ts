// Server-only bookkeeping per crypto payment session (the crypto_session_state
// ledger table). See ledger/models/crypto-session-state.ts for the statuses.

export type SessionStateStatus =
  | "idle"
  | "awaiting"
  | "confirming"
  | "verified"
  | "completed"
  | "flagged"
  | "closed"
  | "orphaned"
  | "expired"

export type SessionStateRow = {
  id: string
  payment_session_id: string
  payment_collection_id: string | null
  cart_id: string | null
  chain: string | null
  tx_hash: string | null
  amount: string | null
  status: SessionStateStatus
  submitted_hashes: unknown
  first_submitted_at: Date | string | null
  verified_at: Date | string | null
  completion_attempts: number
  last_error: string | null
  flagged_at: Date | string | null
  orphaned_at: Date | string | null
  orphan: Record<string, unknown> | null
  alerted_at?: Date | string | null
}

/** The slice of the ledger service the state helpers need. */
export type SessionStateLedger = {
  listCryptoSessionStates(
    filter: Record<string, unknown>,
    config?: Record<string, unknown>
  ): Promise<SessionStateRow[]>
  createCryptoSessionStates(data: Record<string, unknown>): Promise<SessionStateRow>
  updateCryptoSessionStates(data: Record<string, unknown>): Promise<unknown>
}

/** Distinct transaction hashes one payment session may submit. */
export const MAX_HASHES_PER_SESSION = 3
/** Distinct transaction hashes all sessions of one cart (payment collection) may submit. */
export const MAX_HASHES_PER_CART = 5

export const TOO_MANY_HASHES_MESSAGE =
  "Too many different transaction hashes were submitted for this order. " +
  "If you have paid, contact support with your transaction hash."

export function hashesOf(row: Pick<SessionStateRow, "submitted_hashes"> | null | undefined): string[] {
  const value = row?.submitted_hashes
  return Array.isArray(value) ? value.filter((h): h is string => typeof h === "string") : []
}

export async function findState(
  ledger: SessionStateLedger,
  sessionId: string
): Promise<SessionStateRow | null> {
  const [row = null] = await ledger.listCryptoSessionStates({ payment_session_id: sessionId })
  return row
}

/**
 * Updates the session's state row, creating it when missing. Only the given
 * fields change. Returns the row as it is afterwards.
 */
export async function upsertState(
  ledger: SessionStateLedger,
  sessionId: string,
  patch: Partial<Omit<SessionStateRow, "id" | "payment_session_id">>,
  existing?: SessionStateRow | null
): Promise<SessionStateRow> {
  const row = existing === undefined ? await findState(ledger, sessionId) : existing
  if (!row) {
    try {
      return await ledger.createCryptoSessionStates({ payment_session_id: sessionId, ...patch })
    } catch (error) {
      // A concurrent request created it first (unique payment_session_id).
      const winner = await findState(ledger, sessionId)
      if (!winner) {
        throw error
      }
      await ledger.updateCryptoSessionStates({ id: winner.id, ...patch })
      return { ...winner, ...patch } as SessionStateRow
    }
  }
  await ledger.updateCryptoSessionStates({ id: row.id, ...patch })
  return { ...row, ...patch } as SessionStateRow
}

export type SubmissionCheck =
  | { allowed: true; row: SessionStateRow | null; isNew: boolean }
  | { allowed: false; reason: "session_limit" | "cart_limit" }

/**
 * Rate limit on distinct hashes: a session may submit at most
 * MAX_HASHES_PER_SESSION different hashes, and all sessions of one cart at
 * most MAX_HASHES_PER_CART. Re-submitting (or the job re-checking) a hash
 * already recorded is always allowed and writes nothing.
 */
export async function recordSubmittedHash(
  ledger: SessionStateLedger,
  args: {
    sessionId: string
    collectionId: string | null
    cartId: string | null
    hash: string
    limits?: { perSession: number; perCart: number }
  }
): Promise<SubmissionCheck> {
  const perSession = args.limits?.perSession ?? MAX_HASHES_PER_SESSION
  const perCart = args.limits?.perCart ?? MAX_HASHES_PER_CART
  const row = await findState(ledger, args.sessionId)
  const own = hashesOf(row)
  if (own.includes(args.hash)) {
    return { allowed: true, row, isNew: false }
  }
  if (own.length >= perSession) {
    return { allowed: false, reason: "session_limit" }
  }
  if (args.collectionId) {
    const cartRows = await ledger.listCryptoSessionStates({
      payment_collection_id: args.collectionId,
    })
    const cartHashes = new Set(cartRows.flatMap((r) => hashesOf(r)))
    if (!cartHashes.has(args.hash) && cartHashes.size >= perCart) {
      return { allowed: false, reason: "cart_limit" }
    }
  }
  const updated = await upsertState(
    ledger,
    args.sessionId,
    {
      submitted_hashes: [...own, args.hash],
      ...(args.collectionId ? { payment_collection_id: args.collectionId } : {}),
      ...(args.cartId ? { cart_id: args.cartId } : {}),
    },
    row
  )
  return { allowed: true, row: updated, isNew: true }
}

export function toTime(value: Date | string | null | undefined): number | undefined {
  if (!value) {
    return undefined
  }
  const time = value instanceof Date ? value.getTime() : Date.parse(value)
  return Number.isFinite(time) ? time : undefined
}
