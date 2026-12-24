import { ChainId } from "./chains"
import { CryptoSessionData } from "./session"
import { SessionStateRow, SessionStateStatus, toTime } from "./state"

// How long after a customer first submits a transaction the background job
// keeps re-checking a hash that is not mined yet. Matches the old Rapidfire
// app (90 checks, 2 minutes apart). Measured from `first_submitted_at` on the
// state row, which is stored once.
export const RECHECK_WINDOW_MS = 3 * 60 * 60 * 1000

// A transfer already mined with the exact amount (waiting for confirmations)
// is a real payment, so it is followed for longer.
export const CONFIRMING_WINDOW_MS = 24 * 60 * 60 * 1000

// Explorer calls per run (re-checks of submitted hashes), so a backlog cannot
// hammer the block explorers.
export const MAX_CHECKS_PER_RUN = 50

// Cart completions per run for verified payments. These need no explorer call
// and always run before any re-check.
export const MAX_COMPLETIONS_PER_RUN = 50

// completeCartWorkflow holds a per-cart lock for 2 minutes (TWO_MINUTES in
// @medusajs/core-flows cart/workflows/complete-cart.js; the constant is not
// exported, so it is mirrored here). Check it after a core upgrade.
export const COMPLETE_CART_LOCK_TTL_MS = 2 * 60 * 1000

// Safety margin on top of that TTL, so a retry never lands while a completion
// that is still running holds (or has only just released) the cart lock.
export const COMPLETE_CART_RETRY_MARGIN_MS = 60 * 1000

// An authorized session whose cart is still not completed is left alone this
// long (the cart lock TTL plus a 60 s margin) so a completion that is still
// running finishes first; after that the job completes the cart itself.
// Retrying is safe because the provider refuses to cancel a crypto payment
// (service.ts cancelPayment): a completion that failed after authorizing
// leaves an authorized session with a usable payment, which the retry reuses.
export const AUTHORIZED_RETRY_AFTER_MS = COMPLETE_CART_LOCK_TTL_MS + COMPLETE_CART_RETRY_MARGIN_MS

// Crypto payments created this long ago or less are scanned for orders that
// were placed with a canceled payment.
export const CANCELED_PAYMENT_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000

// `last_error` of a row flagged because its order holds a canceled payment
// starts with this code (also the staff-action kind).
export const CANCELED_PAYMENT_ORDER_CODE = "paid_order_canceled_payment"

// Rows are loaded (sessions and carts) in batches of this size.
const BATCH_SIZE = 50

export const STAFF_ACTION_PREFIX = "PAID CRYPTO ORDER NEEDS STAFF ACTION"
export const ORPHANED_PREFIX = "SUBMITTED CRYPTO PAYMENT ORPHANED"
export const EXPIRED_PREFIX = "SUBMITTED CRYPTO PAYMENT EXPIRED UNCONFIRMED"

// Awaiting rows past the window that are expired per run (no explorer calls).
export const MAX_EXPIRIES_PER_RUN = 200

// Staff-action events emitted per run (each row alerts once: alerted_at).
export const MAX_ALERTS_PER_RUN = 50

/** Rows in these statuses need a person; each emits one staff-action event. */
export const ALERT_STATUSES: SessionStateStatus[] = ["flagged", "orphaned", "expired"]

/** Payload of the crypto-payment.staff-action-required event (src/subscribers/crypto-staff-action-email.ts). */
export type StaffActionPayload = {
  kind:
    | "paid_crypto_needs_action"
    | "paid_order_canceled_payment"
    | "orphaned_crypto_payment"
    | "expired_crypto_payment"
  payment_session_id: string
  cart_id: string | null
  order_id: string | null
  reason: string
}

export type RecheckCandidate = {
  payment_session_id: string
  chain: ChainId
  tx_hash: string
}

export type RecheckSession = {
  id: string
  status?: string | null
  authorized_at?: Date | string | null
  payment_collection_id?: string | null
  amount?: unknown
  currency_code?: string
  data?: Record<string, unknown> | null
}

/** Position of the last awaiting row re-checked, so the next run resumes after it. */
export type RecheckCursor = { first_submitted_at: number; id: string }

/**
 * The transaction the job should re-verify for a session, or null when there
 * is nothing to do: no hash is tracked, or the payment is already verified.
 * The time window is applied to the state rows, not here.
 */
export function recheckCandidate(session: RecheckSession): RecheckCandidate | null {
  const data = (session.data ?? {}) as Partial<CryptoSessionData>
  if (data.verification) {
    return null
  }
  if (data.tx && data.tx.status === "pending") {
    return { payment_session_id: session.id, chain: data.tx.chain, tx_hash: data.tx.hash }
  }
  if (data.pending_tx) {
    return {
      payment_session_id: session.id,
      chain: data.pending_tx.chain,
      tx_hash: data.pending_tx.hash,
    }
  }
  return null
}

export function isAuthorizedOrCaptured(session: RecheckSession): boolean {
  return (
    Boolean(session.authorized_at) ||
    session.status === "authorized" ||
    session.status === "captured"
  )
}

export type RecheckCart = { id: string; completed_at?: Date | string | null }

/** Medusa's payment for a session, as far as the job needs it. */
export type SessionPayment = {
  id: string
  canceled_at?: Date | string | null
  captured_at?: Date | string | null
  /** Capture rows (any capture means money was recorded on it). */
  captures?: number
}

/** An order placed with a crypto payment that Medusa canceled (order still open, nothing captured). */
export type CanceledPaymentOrder = {
  payment_id: string
  payment_session_id: string
  payment_collection_id: string | null
  order_id: string
  /** From the payment's own data and the collection's cart, for rows the job never tracked. */
  cart_id?: string | null
  chain?: string | null
  tx_hash?: string | null
  amount?: string | null
}

/** Chain, hash and amount from crypto payment/session data (null when unreadable). */
export function transferOf(data: Record<string, unknown> | null | undefined): {
  chain: string | null
  tx_hash: string | null
  amount: string | null
} {
  const d = (data ?? {}) as Partial<CryptoSessionData>
  return {
    chain: typeof d.chain === "string" ? d.chain : null,
    tx_hash: typeof d.tx?.hash === "string" ? d.tx.hash : null,
    amount: typeof d.amount === "string" ? d.amount : null,
  }
}

type Logger = {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

export type RecheckDeps = {
  /**
   * Every state row with one of the statuses (paged by the caller, no cap),
   * optionally only those first submitted at or after `sinceIso`.
   */
  listStates(statuses: SessionStateStatus[], sinceIso?: string): Promise<SessionStateRow[]>
  /** Payment sessions by id; missing ids are deleted sessions. */
  sessionsByIds(ids: string[]): Promise<Map<string, RecheckSession>>
  /** Carts keyed by payment collection id. */
  cartsByCollection(collectionIds: string[]): Promise<Map<string, RecheckCart>>
  /** Re-runs on-chain verification; returns the submit workflow's state. */
  verifyTx(candidate: RecheckCandidate): Promise<string>
  /** Completes the cart through completeCartWorkflow; returns the order id. */
  completeCart(cartId: string): Promise<string>
  updateState(id: string, patch: Partial<SessionStateRow>): Promise<void>
  isVerified(data: Record<string, unknown>): boolean
  /**
   * Emits crypto-payment.staff-action-required. Optional: without it no event
   * is sent and alerted_at stays empty (the log lines still go out).
   */
  emitStaffAction?(payload: StaffActionPayload): Promise<void>
  /** Rows in `statuses` whose alert was not sent yet (alerted_at empty). Falls back to listStates. */
  listUnalerted?(statuses: SessionStateStatus[], limit: number): Promise<SessionStateRow[]>
  /**
   * Medusa's payment for a session (null when none). Checked after the job
   * completes a cart, so an order placed with a canceled payment is flagged.
   */
  paymentOfSession?(sessionId: string): Promise<SessionPayment | null>
  /**
   * Orders placed with a crypto payment created at or after `sinceIso` that
   * Medusa canceled while the order stayed open and nothing was captured.
   */
  listCanceledPaymentOrders?(sinceIso: string): Promise<CanceledPaymentOrder[]>
  /** State row of a session (null when none) and row creation, for the scan above. */
  findState?(sessionId: string): Promise<SessionStateRow | null>
  createState?(sessionId: string, patch: Partial<SessionStateRow>): Promise<SessionStateRow>
  cursor?: { get(): RecheckCursor | null; set(cursor: RecheckCursor | null): void }
  logger: Logger
  now: number
  maxAttempts: number
  maxChecksPerRun?: number
  maxCompletionsPerRun?: number
}

export type RecheckSummary = {
  /** Re-checks (explorer calls) made. */
  checked: number
  /** Cart completions attempted. */
  completions: number
  confirmed: string[]
  completed: string[]
  flagged: string[]
  orphaned: string[]
  /** Awaiting rows whose 3 h window closed without the hash being mined. */
  expired: string[]
  /** Rows a staff-action event was emitted for in this run. */
  alerted: string[]
  /** Sessions newly flagged because their order holds a canceled crypto payment. */
  canceledPaymentOrders: string[]
}

const firstSubmitted = (row: SessionStateRow) => toTime(row.first_submitted_at) ?? 0

const byFirstSubmitted = (a: SessionStateRow, b: SessionStateRow) =>
  firstSubmitted(a) - firstSubmitted(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

const afterCursor = (row: SessionStateRow, cursor: RecheckCursor) =>
  firstSubmitted(row) > cursor.first_submitted_at ||
  (firstSubmitted(row) === cursor.first_submitted_at && row.id > cursor.id)

/** Awaiting rows in first-submitted order, starting after the cursor and wrapping around. */
export function rotateFromCursor(
  rows: SessionStateRow[],
  cursor: RecheckCursor | null
): SessionStateRow[] {
  const sorted = [...rows].sort(byFirstSubmitted)
  if (!cursor) {
    return sorted
  }
  const start = sorted.findIndex((row) => afterCursor(row, cursor))
  return start <= 0 ? sorted : [...sorted.slice(start), ...sorted.slice(0, start)]
}

/**
 * One run of the background re-check, driven by the crypto_session_state
 * ledger rows (not by payment-session `updated_at`, which anyone could bump):
 *
 * 1. Verified payments first, always: their carts are completed (no explorer
 *    call), oldest verification first, up to MAX_COMPLETIONS_PER_RUN.
 * 2. Then re-checks, up to MAX_CHECKS_PER_RUN explorer calls: transfers already
 *    mined with the exact amount ("confirming") first, then hashes not on-chain
 *    yet ("awaiting") in first-submitted order, resuming after the last one
 *    checked in the previous run, so every candidate gets a turn.
 *
 * Rows whose cart is completed, whose session was deleted, or that have
 * nothing left to check are settled without using the budget. A verified
 * payment whose cart cannot be completed is retried up to `maxAttempts` times
 * (counted on the state row); then the row is flagged and an error starting
 * with STAFF_ACTION_PREFIX is logged.
 */
export async function runRecheck(deps: RecheckDeps): Promise<RecheckSummary> {
  const { now } = deps
  const summary: RecheckSummary = {
    checked: 0,
    completions: 0,
    confirmed: [],
    completed: [],
    flagged: [],
    orphaned: [],
    expired: [],
    alerted: [],
    canceledPaymentOrders: [],
  }
  let completionsLeft = deps.maxCompletionsPerRun ?? MAX_COMPLETIONS_PER_RUN
  let checksLeft = deps.maxChecksPerRun ?? MAX_CHECKS_PER_RUN

  // 1. Verified payments.
  const verified = (await deps.listStates(["verified"])).sort(
    (a, b) =>
      (toTime(a.verified_at) ?? firstSubmitted(a)) - (toTime(b.verified_at) ?? firstSubmitted(b)) ||
      byFirstSubmitted(a, b)
  )
  await inBatches(deps, verified, async (row, session, cart) => {
    if (completionsLeft <= 0) {
      return "stop"
    }
    if (await settle(deps, summary, row, session, cart)) {
      return
    }
    const live = session as RecheckSession
    const data = (live.data ?? {}) as Record<string, unknown>
    if (!deps.isVerified(data)) {
      // The row ran ahead of the session (e.g. a failed write): re-derive it.
      const current = data as Partial<CryptoSessionData>
      await deps.updateState(row.id, {
        status:
          current.tx?.status === "pending" ? "confirming" : current.pending_tx ? "awaiting" : "closed",
      })
      return
    }
    completionsLeft--
    await completeVerified(deps, summary, row, live, cart)
  })

  // 2. Re-checks of submitted hashes.
  const confirming = (
    await deps.listStates(["confirming"], new Date(now - CONFIRMING_WINDOW_MS).toISOString())
  ).sort(byFirstSubmitted)
  // Every awaiting row: those inside the window are re-checked, the rest expire.
  const windowStart = now - RECHECK_WINDOW_MS
  const allAwaiting = await deps.listStates(["awaiting"])
  const awaitingRows = allAwaiting.filter((row) => firstSubmitted(row) >= windowStart)
  const expiredRows = allAwaiting
    .filter((row) => firstSubmitted(row) < windowStart)
    .sort(byFirstSubmitted)
    .slice(0, MAX_EXPIRIES_PER_RUN)
  const awaiting = rotateFromCursor(awaitingRows, deps.cursor?.get() ?? null)
  let lastAwaiting: SessionStateRow | null = null

  await inBatches(deps, [...confirming, ...awaiting], async (row, session, cart) => {
    if (checksLeft <= 0) {
      return "stop"
    }
    if (await settle(deps, summary, row, session, cart)) {
      return
    }
    const live = session as RecheckSession
    const data = (live.data ?? {}) as Record<string, unknown>
    if (deps.isVerified(data)) {
      await deps.updateState(row.id, { status: "verified" })
      if (completionsLeft > 0) {
        completionsLeft--
        await completeVerified(deps, summary, row, live, cart)
      }
      return
    }
    const candidate = recheckCandidate(live)
    if (!candidate) {
      await deps.updateState(row.id, { status: "closed", last_error: "No transaction left to re-check" })
      return
    }

    checksLeft--
    summary.checked++
    if (row.status === "awaiting") {
      lastAwaiting = row
    }
    let state: string
    try {
      state = await deps.verifyTx(candidate)
    } catch (error) {
      deps.logger.warn(
        `Crypto re-check failed for payment session ${row.payment_session_id}: ${(error as Error).message}`
      )
      return
    }
    if (state !== "confirmed" && state !== "already_verified") {
      return
    }
    summary.confirmed.push(row.payment_session_id)
    deps.logger.info(
      `Crypto payment ${candidate.tx_hash} on ${candidate.chain} confirmed for session ${row.payment_session_id}`
    )
    if (completionsLeft > 0) {
      completionsLeft--
      await completeVerified(deps, summary, { ...row, status: "verified" }, live, cart)
    }
  })

  if (lastAwaiting) {
    const last = lastAwaiting as SessionStateRow
    deps.cursor?.set({ first_submitted_at: firstSubmitted(last), id: last.id })
  }

  // 3. Hashes still not mined when their 3 h window closed: expired for staff.
  await inBatches(deps, expiredRows, async (row, session, cart) => {
    if (await settle(deps, summary, row, session, cart)) {
      return
    }
    if (deps.isVerified(((session as RecheckSession).data ?? {}) as Record<string, unknown>)) {
      // The row ran behind the session: it is paid, so the next run completes it.
      await deps.updateState(row.id, { status: "verified" })
      return
    }
    await expire(deps, summary, row)
  })

  // 4. Orders placed with a crypto payment Medusa canceled (any path, e.g. a
  //    payment canceled before the provider refused cancellations).
  await scanCanceledPaymentOrders(deps, summary)

  // 5. One staff-action event per row that needs a person.
  await sendAlerts(deps, summary)
  return summary
}

/**
 * Flags the session's row for an order that holds a canceled crypto payment.
 * Medusa 2.21.2 has no supported way back for such a payment (cancelPayment
 * is one-way, capturePayment refuses a canceled payment, UpdatePaymentDTO
 * carries only the id), so staff must record the money by hand. The row is
 * flagged once with `last_error` starting with CANCELED_PAYMENT_ORDER_CODE and
 * `alerted_at` cleared, so exactly one staff-action event of that kind goes
 * out even when the row alerted earlier for another reason. Returns false when
 * the row was already flagged for this.
 */
export async function flagCanceledPaymentOrder(
  deps: RecheckDeps,
  summary: RecheckSummary,
  row: SessionStateRow | null,
  found: CanceledPaymentOrder
): Promise<boolean> {
  if (row?.status === "flagged" && row.last_error?.startsWith(CANCELED_PAYMENT_ORDER_CODE)) {
    return false
  }
  const known = {
    cart_id: row?.cart_id ?? found.cart_id ?? null,
    chain: row?.chain ?? found.chain ?? null,
    tx_hash: row?.tx_hash ?? found.tx_hash ?? null,
    amount: row?.amount ?? found.amount ?? null,
  }
  const tx = `${known.chain ?? "?"} transaction ${known.tx_hash ?? "?"}, amount ${known.amount ?? "?"}`
  const reason =
    `${CANCELED_PAYMENT_ORDER_CODE}: order ${found.order_id} was placed with crypto payment ${found.payment_id}, ` +
    "which Medusa canceled when an earlier checkout attempt failed after authorizing it. The customer paid " +
    `on-chain (${tx}); the payment cannot be captured, so record the payment by hand.`
  const patch: Partial<SessionStateRow> = {
    status: "flagged",
    flagged_at: new Date(deps.now).toISOString(),
    last_error: reason,
    alerted_at: null,
    ...(found.payment_collection_id ? { payment_collection_id: found.payment_collection_id } : {}),
    ...known,
  }
  if (row) {
    await deps.updateState(row.id, patch)
  } else if (deps.createState) {
    await deps.createState(found.payment_session_id, patch)
  }
  summary.canceledPaymentOrders.push(found.payment_session_id)
  deps.logger.error(
    `${STAFF_ACTION_PREFIX}: order ${found.order_id} (payment session ${found.payment_session_id}, cart ` +
      `${known.cart_id ?? "unknown"}, payment collection ${found.payment_collection_id ?? "unknown"}) holds crypto ` +
      `payment ${found.payment_id}, which Medusa canceled. The customer paid on-chain (${tx}) but the payment ` +
      "cannot be captured; record the payment by hand. Do not treat the order as unpaid."
  )
  return true
}

async function scanCanceledPaymentOrders(deps: RecheckDeps, summary: RecheckSummary) {
  if (!deps.listCanceledPaymentOrders || !deps.findState) {
    return
  }
  let found: CanceledPaymentOrder[]
  try {
    found = await deps.listCanceledPaymentOrders(
      new Date(deps.now - CANCELED_PAYMENT_LOOKBACK_MS).toISOString()
    )
  } catch (error) {
    deps.logger.warn(`Crypto canceled-payment scan failed: ${(error as Error).message}`)
    return
  }
  for (const item of found) {
    try {
      await flagCanceledPaymentOrder(deps, summary, await deps.findState(item.payment_session_id), item)
    } catch (error) {
      deps.logger.warn(
        `Could not flag order ${item.order_id} with canceled crypto payment ${item.payment_id}: ${(error as Error).message}`
      )
    }
  }
}

/** An unmined hash whose window closed: logged for staff, never re-checked again. */
async function expire(deps: RecheckDeps, summary: RecheckSummary, row: SessionStateRow) {
  await deps.updateState(row.id, {
    status: "expired",
    last_error: `Transaction not mined within ${RECHECK_WINDOW_MS / 3_600_000} h of the first submission`,
  })
  summary.expired.push(row.payment_session_id)
  deps.logger.error(
    `${EXPIRED_PREFIX}: payment session ${row.payment_session_id} (cart ${row.cart_id ?? "unknown"}, ` +
      `payment collection ${row.payment_collection_id ?? "unknown"}), ${row.chain ?? "?"} transaction ` +
      `${row.tx_hash ?? "?"} for amount ${row.amount ?? "?"} was not mined within ` +
      `${RECHECK_WINDOW_MS / 3_600_000} h of its first submission (${
        row.first_submitted_at ? new Date(row.first_submitted_at).toISOString() : "unknown"
      }). Automatic re-checks stopped; if the customer says they paid, check the hash on the block explorer.`
  )
}

/** The staff-action event for a row that needs a person (flagged, orphaned or expired). */
export function staffActionFor(row: SessionStateRow): StaffActionPayload | null {
  const base = {
    payment_session_id: row.payment_session_id,
    cart_id: row.cart_id ?? null,
    order_id: null,
  }
  const tx = `${row.chain ?? "?"} transaction ${row.tx_hash ?? "?"}, amount ${row.amount ?? "?"}`
  if (row.status === "flagged" && row.last_error?.startsWith(CANCELED_PAYMENT_ORDER_CODE)) {
    return {
      ...base,
      order_id: canceledPaymentOrderId(row),
      kind: "paid_order_canceled_payment",
      reason: row.last_error,
    }
  }
  if (row.status === "flagged") {
    return {
      ...base,
      kind: "paid_crypto_needs_action",
      reason: `completion_failed: ${row.last_error ?? "the cart could not be completed"} (${tx})`,
    }
  }
  if (row.status === "orphaned") {
    const orphan = (row.orphan ?? {}) as Record<string, unknown>
    const paid =
      orphan.verified === true ||
      orphan.mined === true ||
      orphan.status_before === "verified" ||
      orphan.status_before === "confirming"
    return {
      ...base,
      kind: paid ? "paid_crypto_needs_action" : "orphaned_crypto_payment",
      reason: `orphaned: the payment session was deleted while holding ${tx}${
        paid ? " (paid on-chain, no order)" : " (not seen on-chain)"
      }`,
    }
  }
  if (row.status === "expired") {
    return {
      ...base,
      kind: "expired_crypto_payment",
      reason: `expired_unconfirmed: ${tx} was not mined within ${RECHECK_WINDOW_MS / 3_600_000} h of the first submission`,
    }
  }
  return null
}

/** The order id written into `last_error` by flagCanceledPaymentOrder. */
export function canceledPaymentOrderId(row: Pick<SessionStateRow, "last_error">): string | null {
  const match = row.last_error?.match(new RegExp(`^${CANCELED_PAYMENT_ORDER_CODE}: order (\\S+) `))
  return match?.[1] ?? null
}

async function sendAlerts(deps: RecheckDeps, summary: RecheckSummary) {
  if (!deps.emitStaffAction) {
    return
  }
  const rows = deps.listUnalerted
    ? await deps.listUnalerted(ALERT_STATUSES, MAX_ALERTS_PER_RUN)
    : (await deps.listStates(ALERT_STATUSES)).filter((row) => !row.alerted_at)
  for (const row of rows.slice(0, MAX_ALERTS_PER_RUN)) {
    const payload = staffActionFor(row)
    if (!payload || row.alerted_at) {
      continue
    }
    try {
      await deps.emitStaffAction(payload)
      await deps.updateState(row.id, { alerted_at: new Date(deps.now).toISOString() })
      summary.alerted.push(row.payment_session_id)
    } catch (error) {
      // Not marked: the next run tries again.
      deps.logger.warn(
        `Could not emit the staff-action event for payment session ${row.payment_session_id}: ${(error as Error).message}`
      )
    }
  }
}

type RowHandler = (
  row: SessionStateRow,
  session: RecheckSession | undefined,
  cart: RecheckCart | undefined
) => Promise<"stop" | void>

/** Loads sessions and carts for the rows a batch at a time and calls `handle` in order. */
async function inBatches(deps: RecheckDeps, rows: SessionStateRow[], handle: RowHandler) {
  for (let start = 0; start < rows.length; start += BATCH_SIZE) {
    const batch = rows.slice(start, start + BATCH_SIZE)
    const sessions = await deps.sessionsByIds(batch.map((r) => r.payment_session_id))
    const collectionIds = [
      ...new Set(
        batch
          .map((r) => r.payment_collection_id ?? sessions.get(r.payment_session_id)?.payment_collection_id)
          .filter((id): id is string => Boolean(id))
      ),
    ]
    const carts = collectionIds.length
      ? await deps.cartsByCollection(collectionIds)
      : new Map<string, RecheckCart>()
    for (const row of batch) {
      const session = sessions.get(row.payment_session_id)
      const collectionId = row.payment_collection_id ?? session?.payment_collection_id
      const cart = collectionId ? carts.get(collectionId) : undefined
      try {
        if ((await handle(row, session, cart)) === "stop") {
          return
        }
      } catch (error) {
        deps.logger.warn(
          `Crypto re-check failed for payment session ${row.payment_session_id}: ${(error as Error).message}`
        )
      }
    }
  }
}

/**
 * Settles rows that need no work: completed carts, deleted sessions (logged
 * for staff), and sessions authorized less than AUTHORIZED_RETRY_AFTER_MS ago
 * (a completion may still be running). Returns true when settled; an older
 * authorized session is not settled, so the caller completes its cart again.
 */
async function settle(
  deps: RecheckDeps,
  summary: RecheckSummary,
  row: SessionStateRow,
  session: RecheckSession | undefined,
  cart: RecheckCart | undefined
): Promise<boolean> {
  if (cart?.completed_at) {
    await deps.updateState(row.id, { status: "completed" })
    return true
  }
  if (!session) {
    await reportOrphan(deps, row)
    summary.orphaned.push(row.payment_session_id)
    return true
  }
  if (!isAuthorizedOrCaptured(session)) {
    return false
  }
  // Authorized but the cart is not completed: a completion is under way, or
  // one failed after authorizing. Let a running one finish (the cart lock
  // would make the job wait for it anyway), then retry: the payment is still
  // usable, and failures count towards maxAttempts like any other.
  const since = toTime(session.authorized_at) ?? toTime(row.verified_at)
  return since !== undefined && deps.now - since < AUTHORIZED_RETRY_AFTER_MS
}

/**
 * A session holding a submitted or verified hash no longer exists (deleted by
 * Medusa, e.g. after the cart total changed). The provider's deletePayment
 * normally logs it first; this covers deletions it did not see.
 */
async function reportOrphan(deps: RecheckDeps, row: SessionStateRow) {
  const paid = row.status === "verified" || row.status === "confirming"
  if (!row.orphaned_at) {
    deps.logger.error(
      `${paid ? STAFF_ACTION_PREFIX : ORPHANED_PREFIX}: payment session ${row.payment_session_id} ` +
        `(cart ${row.cart_id ?? "unknown"}, payment collection ${row.payment_collection_id ?? "unknown"}) ` +
        `was deleted while holding ${row.chain ?? "?"} transaction ${row.tx_hash ?? "?"} for amount ` +
        `${row.amount ?? "?"} (status ${row.status}). ` +
        (paid
          ? "The payment is on-chain but no order will be created automatically."
          : "If the transaction is mined with that amount, the customer has paid without an order.")
    )
  }
  await deps.updateState(row.id, {
    status: "orphaned",
    orphaned_at: row.orphaned_at ?? new Date(deps.now).toISOString(),
    orphan: row.orphan ?? {
      reported_by: "recheck-job",
      status_before: row.status,
      chain: row.chain,
      tx_hash: row.tx_hash,
      amount: row.amount,
      payment_collection_id: row.payment_collection_id,
      cart_id: row.cart_id,
    },
  })
}

async function completeVerified(
  deps: RecheckDeps,
  summary: RecheckSummary,
  row: SessionStateRow,
  session: RecheckSession,
  cart: RecheckCart | undefined
) {
  const { logger } = deps
  summary.completions++
  if (!cart) {
    await flag(deps, summary, row, "the payment session has no cart to complete")
    return
  }
  let orderId: string
  try {
    orderId = await deps.completeCart(cart.id)
  } catch (error) {
    await recordCompletionFailure(deps, summary, row, cart.id, error as Error)
    return
  }
  // completeCartWorkflow reuses the payment of an authorized session as it is.
  // One that Medusa canceled earlier makes an order staff must fix by hand.
  const payment = await deps.paymentOfSession?.(session.id).catch(() => null)
  if (payment?.canceled_at && !payment.captured_at && !payment.captures) {
    await flagCanceledPaymentOrder(
      deps,
      summary,
      { ...row, cart_id: row.cart_id ?? cart.id },
      {
        payment_id: payment.id,
        payment_session_id: session.id,
        payment_collection_id: row.payment_collection_id ?? session.payment_collection_id ?? null,
        order_id: orderId,
        cart_id: cart.id,
        ...transferOf(session.data),
      }
    )
    return
  }
  await deps.updateState(row.id, { status: "completed", cart_id: cart.id })
  summary.completed.push(row.payment_session_id)
  logger.info(`Completed cart ${cart.id} after background crypto confirmation (order ${orderId})`)
}

async function flag(
  deps: RecheckDeps,
  summary: RecheckSummary,
  row: SessionStateRow,
  reason: string,
  attempts = row.completion_attempts ?? 0
) {
  await deps.updateState(row.id, {
    status: "flagged",
    flagged_at: new Date(deps.now).toISOString(),
    last_error: reason,
    completion_attempts: attempts,
  })
  summary.flagged.push(row.payment_session_id)
  deps.logger.error(
    `${STAFF_ACTION_PREFIX}: payment session ${row.payment_session_id}, cart ${row.cart_id ?? "unknown"}, ` +
      `${row.chain ?? "?"} transaction ${row.tx_hash ?? "?"}, amount ${row.amount ?? "?"}. The on-chain ` +
      `payment is verified but ${reason}; automatic retries stopped.`
  )
}

/**
 * Counts a failed completion on the state row; flags it when retries are used
 * up. A completion that failed after authorizing leaves the session authorized
 * with a usable payment (the provider refuses cancellation), so it is retried
 * like any other failure.
 */
async function recordCompletionFailure(
  deps: RecheckDeps,
  summary: RecheckSummary,
  row: SessionStateRow,
  cartId: string,
  error: Error
) {
  const { now, maxAttempts, logger } = deps
  const attempts = (row.completion_attempts ?? 0) + 1
  const message = error.message || String(error)
  if (attempts >= maxAttempts) {
    await flag(
      deps,
      summary,
      { ...row, cart_id: row.cart_id ?? cartId },
      `completing cart ${cartId} failed ${attempts} time(s) (last error: ${message})`,
      attempts
    )
    return
  }
  await deps.updateState(row.id, {
    completion_attempts: attempts,
    last_error: message,
    cart_id: row.cart_id ?? cartId,
  })
  logger.warn(
    `Crypto payment session ${row.payment_session_id} is verified but completing cart ${cartId} failed ` +
      `(attempt ${attempts} of ${maxAttempts}) at ${new Date(now).toISOString()}: ${message}`
  )
}
