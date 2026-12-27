import { createHash, randomUUID } from "node:crypto"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { CashAppConfig, loadCashAppConfig } from "./config"
import type { CashAppAdmissionAttempt, CashAppAdmissionStore, CashAppCheckoutAdmission, CashAppLedger, CashAppPaymentRecord } from "./ledger-types"
import { resolveLedger } from "./load"
import { isCashAppProviderId } from "./session"

// Abuse limits for the manual Cash App rail. Placing a Cash App order reserves
// stock for up to 48-72 h without any money moving, so one buyer may hold at
// most CASHAPP_MAX_OPEN_UNPAID (default 2) open unpaid Cash App orders, counted
// separately by email (case-insensitive, trimmed), by customer id and by client
// IP. "Open unpaid" = the order exists and is not canceled, and its Cash App
// payment is neither canceled nor has any capture.
//
// Who placed each order is written onto its cashAppLedger row (digests only)
// by the checkout guard. Paged ledger reads count each buyer's orders and
// durable admissions against Medusa's payments (the source of truth).

export const OPEN_UNPAID_CAP_MESSAGE = "You have unpaid Cash App orders. Please pay or cancel them first."

export const CANCELED_PAYMENT_MESSAGE =
  "This Cash App payment was canceled, so the order cannot be placed with it. Please try again: choose Cash App again and place your order."

/** Page size only; older orders and reservations must never disappear from the cap. */
const CANDIDATES_PER_KEY = 50

export function normalizeBuyerEmail(email: unknown): string | null {
  if (typeof email !== "string") {
    return null
  }
  const trimmed = email.trim().toLowerCase()
  return trimmed.includes("@") ? trimmed : null
}

export function emailDigest(email: unknown): string | null {
  const normalized = normalizeBuyerEmail(email)
  return normalized
    ? createHash("sha256").update(`rf-buyer-email:${normalized}`).digest("hex").slice(0, 32)
    : null
}

export type BuyerKeys = {
  emailDigest?: string | null
  customerId?: string | null
  ipDigest?: string | null
}

export type OpenUnpaidCounts = { email: number; customer: number; ip: number }

/** Which keys are at or over the cap. Empty = allowed. max 0 = no cap. */
export function capViolations(counts: OpenUnpaidCounts, max: number): Array<keyof OpenUnpaidCounts> {
  if (max <= 0) {
    return []
  }
  return (Object.keys(counts) as Array<keyof OpenUnpaidCounts>).filter((key) => counts[key] >= max)
}

type PaymentFacts = {
  payment_session_id?: string | null
  captured_at?: unknown
  canceled_at?: unknown
  captures?: Array<{ id?: string } | null> | null
  payment_collection?: { order?: { id?: string; status?: string | null } | null } | null
}

/** A Medusa payment that still blocks the buyer: order placed and open, nothing captured, not canceled. */
export function isOpenUnpaid(payment: PaymentFacts | undefined): boolean {
  if (!payment) {
    return false
  }
  const order = payment.payment_collection?.order
  return Boolean(
    order?.id &&
      order.status !== "canceled" &&
      !payment.captured_at &&
      !payment.canceled_at &&
      !(payment.captures ?? []).some(Boolean)
  )
}

type QueryLike = {
  graph: (args: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{
    data: unknown[]
  }>
}

type AdmissionRecoveryDeps = {
  ledger: CashAppAdmissionStore
  workflowState?: CashAppCheckoutDeps["workflowState"]
  logger?: LoggerLike
}

async function admissionRows(ledger: CashAppAdmissionStore, marker: Record<string, unknown>): Promise<CashAppPaymentRecord[]> {
  const rows: CashAppPaymentRecord[] = []
  for (let skip = 0; ; skip += CANDIDATES_PER_KEY) {
    const page = await ledger.listCashAppPayments({ checkout_admission: marker }, {
      skip, take: CANDIDATES_PER_KEY, order: { id: "ASC" },
    })
    rows.push(...page)
    if (page.length < CANDIDATES_PER_KEY) return rows
  }
}

function attemptsOf(admission: CashAppCheckoutAdmission): CashAppAdmissionAttempt[] {
  const attempts = new Map<string, CashAppAdmissionAttempt>()
  for (const attempt of [admission, ...(admission.previous_attempts ?? [])]) {
    if (attempt.workflow_id && attempt.transaction_id) {
      attempts.set(`${attempt.workflow_id}:${attempt.transaction_id}`, {
        workflow_id: attempt.workflow_id, transaction_id: attempt.transaction_id,
      })
    }
  }
  return [...attempts.values()].filter((attempt) => !(admission.settled_attempts ?? []).some((settled) =>
    settled.workflow_id === attempt.workflow_id && settled.transaction_id === attempt.transaction_id
  ))
}

async function unsettledAttempts(attempts: CashAppAdmissionAttempt[], deps: AdmissionRecoveryDeps): Promise<CashAppAdmissionAttempt[]> {
  const unresolved: CashAppAdmissionAttempt[] = []
  for (const attempt of attempts) {
    const state = await deps.workflowState?.(attempt.workflow_id, attempt.transaction_id)
    // FAILED may mean compensation failed. Missing/old state never proves rollback.
    if (state !== "done" && state !== "reverted") {
      if (!state || state === "failed") {
        deps.logger?.warn(`[cashapp] checkout admission retained: native workflow ${attempt.transaction_id} recovery required (${state ?? "unknown"})`)
      }
      unresolved.push(attempt)
    }
  }
  return unresolved
}

async function reconcileAdmission(
  row: CashAppPaymentRecord,
  deps: AdmissionRecoveryDeps,
  decisions?: Map<string, CashAppAdmissionAttempt[]>
): Promise<CashAppPaymentRecord> {
  const admission = row.checkout_admission
  if (!admission?.transaction_id || !admission.workflow_id) return row
  const attempts = attemptsOf(admission)
  let unresolved = decisions?.get(admission.token)
  if (unresolved === undefined) {
    unresolved = await unsettledAttempts(attempts, deps)
    decisions?.set(admission.token, unresolved)
  }
  if (!unresolved.length) {
    return await deps.ledger.updateCashAppPayments({ id: row.id, checkout_admission: null })
  }
  const settled = attempts.filter((attempt) => !unresolved.some((pending) =>
    pending.workflow_id === attempt.workflow_id && pending.transaction_id === attempt.transaction_id
  ))
  if (!settled.length) return row
  // Preserve every positive observation even while another attempt is unknown.
  // Native retention must not turn an already settled attempt into an unknown one.
  return await deps.ledger.updateCashAppPayments({ id: row.id, checkout_admission: {
    ...admission, settled_attempts: [...(admission.settled_attempts ?? []), ...settled],
  } })
}

/**
 * Counts the buyer's open unpaid Cash App orders per key. Rows for the
 * excluded sessions (the cart being completed) are never counted.
 * Including/reconciling admissions requires the caller's admission transaction.
 */
export async function countOpenUnpaidCashApp(
  deps: { ledger: CashAppAdmissionStore; query: QueryLike; workflowState?: CashAppCheckoutDeps["workflowState"]; logger?: LoggerLike },
  keys: BuyerKeys,
  exclude: { sessionIds?: string[]; recordIds?: string[]; cartId?: string; includeAdmissions?: boolean } = {}
): Promise<OpenUnpaidCounts> {
  const counts: OpenUnpaidCounts = { email: 0, customer: 0, ip: 0 }
  const byKey: Array<[keyof OpenUnpaidCounts, string, string | null | undefined]> = [
    ["email", "buyer_email_digest", keys.emailDigest],
    ["customer", "customer_id", keys.customerId],
    ["ip", "client_ip_digest", keys.ipDigest],
  ]
  const rowsByKey = new Map<keyof OpenUnpaidCounts, CashAppPaymentRecord[]>()
  const excludedSessions = new Set(exclude.sessionIds ?? [])
  const excludedRecords = new Set(exclude.recordIds ?? [])
  for (const [name, column, value] of byKey) {
    if (!value) {
      continue
    }
    const rows: CashAppPaymentRecord[] = []
    for (let skip = 0; ; skip += CANDIDATES_PER_KEY) {
      const page = await deps.ledger.listCashAppPayments(
        { [column]: value, ...(exclude.includeAdmissions ? {} : { status: "placed" }) },
        { skip, take: CANDIDATES_PER_KEY, order: { id: "ASC" } }
      )
      rows.push(...page)
      if (page.length < CANDIDATES_PER_KEY) break
    }
    rowsByKey.set(
      name,
      rows.filter(
        (r) =>
          r.payment_session_id &&
          !excludedSessions.has(r.payment_session_id) &&
          !excludedRecords.has(r.id) &&
          !(exclude.cartId && r.checkout_admission?.cart_id === exclude.cartId)
      )
    )
  }
  if (exclude.includeAdmissions) {
    // Confirm terminal state and refresh ledger status BEFORE reading payment
    // facts, so a just-created native order cannot fall between the two reads.
    const reconciled = new Map<string, CashAppPaymentRecord>()
    // Replaced sessions share an attempt. Native completion may finish between
    // row reads, but all its markers must use the same count identity this pass.
    const decisions = new Map<string, CashAppAdmissionAttempt[]>()
    for (const row of [...rowsByKey.values()].flat()) {
      if (!reconciled.has(row.id)) reconciled.set(row.id, await reconcileAdmission(row, deps, decisions))
      Object.assign(row, reconciled.get(row.id))
    }
  }
  const sessionIds = [
    ...new Set([...rowsByKey.values()].flat().map((r) => r.payment_session_id as string)),
  ]
  if (!sessionIds.length) {
    return counts
  }
  const { data } = await deps.query.graph({
    entity: "payment",
    fields: [
      "id",
      "payment_session_id",
      "captured_at",
      "canceled_at",
      "captures.id",
      "payment_collection.order.id",
      "payment_collection.order.status",
    ],
    filters: { payment_session_id: sessionIds },
  })
  const bySession = new Map<string, PaymentFacts>()
  for (const payment of data as PaymentFacts[]) {
    if (payment.payment_session_id) {
      bySession.set(payment.payment_session_id, payment)
    }
  }
  for (const [name, rows] of rowsByKey) {
    // Multiple sessions of one admitted cart occupy one slot. Native orders and
    // their durable admission are the same slot, never two separate counts.
    counts[name] = new Set(rows.filter((r) =>
      (r.status === "placed" && isOpenUnpaid(bySession.get(r.payment_session_id as string))) ||
      (exclude.includeAdmissions && r.checkout_admission)
    ).map((r) => r.checkout_admission?.cart_id ?? r.payment_session_id)).size
  }
  return counts
}

type CartForCashApp = {
  id: string
  email?: string | null
  completed_at?: unknown
  customer_id?: string | null
  customer?: { id?: string | null } | null
  payment_collection?: {
    payment_sessions?: Array<{ id?: string; provider_id?: string | null; status?: string | null } | null> | null
  } | null
}

type PaymentModuleLike = {
  listPayments: (
    filters: Record<string, unknown>,
    config?: Record<string, unknown>
  ) => Promise<Array<{ id: string; canceled_at?: unknown }>>
}

type LoggerLike = { warn(message: string): void }

export type CashAppCheckoutDeps = {
  ledger: CashAppLedger
  query: QueryLike
  admission?: CashAppCheckoutAdmission
  workflowState?: (workflowId: string, transactionId: string) => Promise<string | null>
  payments: PaymentModuleLike
  logger?: LoggerLike
  config?: Pick<CashAppConfig, "maxOpenUnpaid">
  /** The completing request's client IP (null when unknown, e.g. storefront server calls). */
  clientIp?: string | null
  /** Shared checkout cache carries the digest directly, never the raw address. */
  clientIpDigest?: string | null
  ipDigest?: (ip: string) => string
}

export function cashAppSessionsOf(cart: CartForCashApp) {
  const sessions = cart.payment_collection?.payment_sessions ?? []
  // Native completion authorizes the first processable session, not every provider left on the cart.
  const selected = sessions.find((s) =>
    ["pending", "requires_more", "authorized", "captured", "pending_authorization"].includes(String(s?.status))
  )
  if (selected && !isCashAppProviderId(selected.provider_id)) return []
  return sessions.filter(
    (s): s is { id: string; provider_id?: string | null; status?: string | null } =>
      Boolean(s?.id && isCashAppProviderId(s.provider_id))
  )
}

/**
 * Cash App rules checked in completeCartWorkflow's validate hook (through
 * src/lib/checkout-validation.ts), before the order is created:
 *  1. an authorized Cash App session whose payment was canceled (a completion
 *     that failed after authorizing) is refused: Medusa would otherwise reuse
 *     the canceled payment for the new order;
 *  2. the open-unpaid cap per email, customer and IP.
 * Counting and the durable buyer-key reservation commit in one ledger
 * transaction, so another cart cannot consume the same remaining slot.
 */
export async function assertCashAppCheckoutAllowed(cart: CartForCashApp, deps: CashAppCheckoutDeps): Promise<void> {
  const sessions = cashAppSessionsOf(cart)
  if (!sessions.length || cart.completed_at) {
    // Not a Cash App cart, or the order already exists (completion is idempotent).
    return
  }

  const authorized = sessions.filter((s) => s.status === "authorized")
  if (authorized.length) {
    const payments = await deps.payments.listPayments(
      { payment_session_id: authorized.map((s) => s.id) },
      { select: ["id", "canceled_at"] }
    )
    if (payments.some((p) => p.canceled_at)) {
      deps.logger?.warn(
        `[cashapp] refused to complete cart ${cart.id}: its authorized Cash App session holds a canceled payment`
      )
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, CANCELED_PAYMENT_MESSAGE, "shopper_refusal")
    }
  }

  const keys: BuyerKeys = {
    emailDigest: emailDigest(cart.email),
    customerId: cart.customer_id ?? cart.customer?.id ?? null,
    ipDigest: deps.clientIpDigest ?? (deps.clientIp && deps.ipDigest ? deps.ipDigest(deps.clientIp) : null),
  }
  const max = (deps.config ?? loadCashAppConfig(process.env)).maxOpenUnpaid
  const sessionIds = sessions.map((s) => s.id)
  const admission = deps.admission ?? {
    cart_id: cart.id, token: randomUUID(), workflow_id: null, transaction_id: null,
  }
  const write = async (ledger: CashAppAdmissionStore) => {
    const rows = await ledger.listCashAppPayments({ payment_session_id: sessionIds }, { take: sessionIds.length })
    const previous = max > 0 ? await admissionRows(ledger, { cart_id: cart.id }) : []
    if (max > 0) {
      for (const row of [...previous, ...rows]) Object.assign(row, await reconcileAdmission(row, { ...deps, ledger }))
      const counts = await countOpenUnpaidCashApp({ ...deps, ledger }, keys, { sessionIds, cartId: cart.id, includeAdmissions: true })
      const over = capViolations(counts, max)
      if (over.length) {
        deps.logger?.warn(`[cashapp] refused to complete cart ${cart.id}: open unpaid Cash App cap (${max}) reached by ${over.join(", ")}`)
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, OPEN_UNPAID_CAP_MESSAGE, "shopper_refusal")
      }
    }
    if (!rows.length) {
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Cash App checkout reference is missing. Please choose Cash App again.")
    }
    const earlier = new Map<string, CashAppAdmissionAttempt>()
    for (const row of [...previous, ...rows]) {
      if (!row.checkout_admission) continue
      for (const attempt of attemptsOf(row.checkout_admission)) {
        earlier.set(`${attempt.workflow_id}:${attempt.transaction_id}`, attempt)
      }
    }
    const marker = { ...admission, previous_attempts: [...earlier.values()] }
    for (const row of rows) {
      if (max > 0 && row.checkout_admission && (
        row.checkout_admission.cart_id !== cart.id ||
        (row.buyer_email_digest ?? null) !== (keys.emailDigest ?? null) ||
        (row.customer_id ?? null) !== (keys.customerId ?? null) ||
        (row.client_ip_digest ?? null) !== (keys.ipDigest ?? null)
      )) {
        throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This Cash App checkout is already reserved. Retry the original checkout.", "shopper_refusal")
      }
      if (row.status !== "pending" && row.status !== "placed") continue
      await ledger.updateCashAppPayments({
        id: row.id,
        buyer_email_digest: keys.emailDigest ?? null,
        customer_id: keys.customerId ?? null,
        client_ip_digest: keys.ipDigest ?? row.client_ip_digest ?? null,
        ...(max > 0 ? { checkout_admission: marker } : {}),
      })
    }
    // Replacing a payment session on the same cart adopts every prior marker.
    // Keep the earlier buyer keys until this attempt settles, then reconcile all
    // of them against the new workflow, including an interrupted older attempt.
    const currentIds = new Set(rows.map((row) => row.id))
    for (const row of previous) {
      if (row.checkout_admission && !currentIds.has(row.id)) {
        await ledger.updateCashAppPayments({ id: row.id, checkout_admission: marker })
      }
    }
  }
  if (max > 0) {
    if (!deps.ledger.withCashAppAdmissionLock) {
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Cash App checkout admission is unavailable")
    }
    await deps.ledger.withCashAppAdmissionLock(write)
  } else {
    await write(deps.ledger)
  }
}

/** Builds the guard's dependencies from a container. */
export function cashAppCheckoutDeps(
  container: Pick<MedusaContainer, "resolve">,
  extra: Pick<CashAppCheckoutDeps, "clientIp" | "clientIpDigest" | "ipDigest"> = {}
): CashAppCheckoutDeps {
  let logger: LoggerLike | undefined
  try {
    logger = container.resolve(ContainerRegistrationKeys.LOGGER) as LoggerLike
  } catch {
    logger = undefined
  }
  return {
    ledger: resolveLedger(container as MedusaContainer),
    query: container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryLike,
    payments: container.resolve(Modules.PAYMENT) as unknown as PaymentModuleLike,
    logger,
    workflowState: async (workflowId, transactionId) => {
      const engine = container.resolve(Modules.WORKFLOW_ENGINE)
      const [execution] = await engine.listWorkflowExecutions(
        { workflow_id: workflowId, transaction_id: transactionId }, { take: 1, select: ["state"] }
      )
      return execution?.state ?? null
    },
    ...extra,
  }
}

/**
 * "I've paid" extends the auto-cancel deadline only when the buyer has no
 * OTHER open unpaid Cash App order (so reports cannot keep a pile of unpaid
 * orders holding stock).
 */
export async function hasOtherOpenUnpaidCashApp(
  deps: { ledger: CashAppLedger; query: QueryLike },
  email: unknown,
  exclude: { recordId?: string | null; sessionId?: string | null }
): Promise<boolean> {
  const digest = emailDigest(email)
  if (!digest) {
    return false
  }
  const counts = await countOpenUnpaidCashApp(
    deps,
    { emailDigest: digest },
    {
      recordIds: exclude.recordId ? [exclude.recordId] : [],
      sessionIds: exclude.sessionId ? [exclude.sessionId] : [],
    }
  )
  return counts.email > 0
}


/** Fenced rollback: an earlier attempt cannot free a retry's durable admission. */
export async function releaseCashAppAdmission(
  deps: Pick<CashAppCheckoutDeps, "ledger" | "query" | "workflowState" | "logger">,
  sessionIds: string[],
  token: string
): Promise<void> {
  if (!sessionIds.length) return
  if (!deps.ledger.withCashAppAdmissionLock) throw new Error("Cash App checkout admission is unavailable")
  await deps.ledger.withCashAppAdmissionLock(async (ledger) => {
    const owned = await admissionRows(ledger, { token })
    if (!owned.length) return
    for (const row of owned) {
      const admission = row.checkout_admission!
      const predecessors = attemptsOf(admission).filter((attempt) =>
        attempt.workflow_id !== admission.workflow_id || attempt.transaction_id !== admission.transaction_id
      )
      // This rollback proves only its own attempt stopped. An older workflow
      // might still resume after the cart lock's lease, so retain its admission.
      if ((await unsettledAttempts(predecessors, { ...deps, ledger })).length) return
    }
    const ownedSessions = owned.map((row) => row.payment_session_id).filter((id): id is string => Boolean(id))
    const { data } = await deps.query.graph({
      entity: "payment", fields: ["payment_collection.order.id"], filters: { payment_session_id: ownedSessions },
    })
    // Compensation may still be removing the native order. Keep admission until
    // terminal reconciliation if any order remains or the native read fails.
    if ((data as PaymentFacts[]).some((p) => p.payment_collection?.order?.id)) return
    for (const row of owned) await ledger.updateCashAppPayments({ id: row.id, checkout_admission: null })
  })
}


/** The existing 15-minute Cash App job repairs terminal markers before workflow retention expires. */
export async function reconcileCashAppAdmissions(deps: CashAppCheckoutDeps): Promise<void> {
  if (!deps.ledger.withCashAppAdmissionLock) throw new Error("Cash App checkout admission is unavailable")
  let after: string | undefined
  for (;;) {
    const page = await deps.ledger.withCashAppAdmissionLock(async (ledger) => {
      const rows = await ledger.listCashAppPayments({
        checkout_admission: { $ne: null }, ...(after ? { id: { $gt: after } } : {}),
      }, { take: CANDIDATES_PER_KEY, order: { id: "ASC" } })
      for (const row of rows) await reconcileAdmission(row, { ...deps, ledger })
      return rows
    })
    if (page.length < CANDIDATES_PER_KEY) return
    after = page[page.length - 1].id
  }
}
