import type {
  IPaymentModuleService,
  MedusaContainer,
} from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { completeCartWorkflow } from "@medusajs/medusa/core-flows"
import { STAFF_ACTION_EVENT } from "../lib/email/staff-alerts"
import { CRYPTO_PAYMENT_PROVIDER_ID } from "../lib/payment-providers"
import { CRYPTO_LEDGER_MODULE } from "../modules/crypto-payment/ledger"
import { loadCryptoConfig } from "../modules/crypto-payment/lib/config"
import {
  CanceledPaymentOrder,
  RecheckCart,
  RecheckCursor,
  RecheckSession,
  runRecheck,
  transferOf,
} from "../modules/crypto-payment/lib/recheck"
import { hasValidVerification } from "../modules/crypto-payment/lib/session"
import {
  findState,
  type SessionStateLedger,
  type SessionStateRow,
} from "../modules/crypto-payment/lib/state"
import { submitCryptoTxWorkflow } from "../modules/crypto-payment/workflows/submit-crypto-tx"

const PAGE_SIZE = 500

// Where the previous run stopped among hashes that are not on-chain yet, so
// the next run resumes after it and every candidate gets a turn. In memory: a
// restart simply starts again from the oldest submission.
let awaitingCursor: RecheckCursor | null = null

// Re-verifies crypto payments whose transaction was submitted but not yet
// confirmed (3 hours from the first submission for hashes not on-chain yet,
// the old Rapidfire app's window), and completes the cart of verified payments
// when the customer has already left, so a paid customer gets an order.
// Completion runs completeCartWorkflow, so the age-verification hook and every
// other completion check still apply. Work comes from the crypto_session_state
// ledger rows: verified payments first, then mined transfers waiting for
// confirmations, then unmined hashes oldest first with a resume cursor; at most
// 50 explorer calls per run. A paid cart that cannot be completed after
// CRYPTO_COMPLETION_MAX_ATTEMPTS tries, or whose session was deleted, is
// logged as "PAID CRYPTO ORDER NEEDS STAFF ACTION". A hash still not mined
// when its 3 h window closes is marked expired and logged as "SUBMITTED CRYPTO
// PAYMENT EXPIRED UNCONFIRMED". An order placed with a crypto payment that
// Medusa canceled (seen right after the job completes a cart, and by a scan of
// canceled crypto payments of the last 30 days whose order is still open) is
// flagged too ("paid_order_canceled_payment"). Every flagged, orphaned or
// expired row emits one `crypto-payment.staff-action-required` event (the
// staff email), recorded in alerted_at so it is sent once per kind. Rules live
// in lib/recheck.ts (runRecheck).
// Does nothing until crypto payments are configured.
export default async function recheckCryptoPayments(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const config = loadCryptoConfig(process.env)
  if (!config.signingSecret || Object.keys(config.wallets).length === 0) {
    return
  }

  const paymentModule: IPaymentModuleService = container.resolve(Modules.PAYMENT)
  const eventBus = container.resolve(Modules.EVENT_BUS)
  const ledger = container.resolve(CRYPTO_LEDGER_MODULE) as unknown as SessionStateLedger
  const select = [
    "id",
    "status",
    "authorized_at",
    "payment_collection_id",
    "amount",
    "currency_code",
    "data",
  ]

  await runRecheck({
    logger,
    now: Date.now(),
    maxAttempts: config.completionMaxAttempts,
    cursor: {
      get: () => awaitingCursor,
      set: (cursor) => {
        awaitingCursor = cursor
      },
    },
    listStates: async (statuses, sinceIso) => {
      // Paged: no cap on how many rows are considered, only on the work done.
      const rows: SessionStateRow[] = []
      for (let skip = 0; ; skip += PAGE_SIZE) {
        const page = await ledger.listCryptoSessionStates(
          {
            status: statuses,
            ...(sinceIso ? { first_submitted_at: { $gte: sinceIso } } : {}),
          },
          { take: PAGE_SIZE, skip, order: { first_submitted_at: "ASC", id: "ASC" } }
        )
        rows.push(...page)
        if (page.length < PAGE_SIZE) {
          return rows
        }
      }
    },
    sessionsByIds: async (ids) => {
      const sessions = ids.length
        ? ((await paymentModule.listPaymentSessions(
            { id: ids },
            { select, take: ids.length }
          )) as unknown as RecheckSession[])
        : []
      return new Map(sessions.map((s) => [s.id, s]))
    },
    cartsByCollection: async (ids) => {
      const { data: collections } = await query.graph({
        entity: "payment_collection",
        fields: ["id", "cart.id", "cart.completed_at"],
        filters: { id: ids },
      })
      const carts = new Map<string, RecheckCart>()
      for (const collection of collections as Array<{ id: string; cart?: RecheckCart | null }>) {
        if (collection.cart) {
          carts.set(collection.id, collection.cart)
        }
      }
      return carts
    },
    verifyTx: async (candidate) => {
      const { result } = await submitCryptoTxWorkflow(container).run({ input: candidate })
      return result.state
    },
    completeCart: async (cartId) => {
      const { result } = await completeCartWorkflow(container).run({ input: { id: cartId } })
      return result.id
    },
    updateState: async (id, patch) => {
      await ledger.updateCryptoSessionStates({ id, ...patch })
    },
    isVerified: (data) => hasValidVerification(data, config.signingSecret),
    emitStaffAction: async (payload) => {
      await eventBus.emit({ name: STAFF_ACTION_EVENT, data: payload })
    },
    listUnalerted: async (statuses, limit) =>
      ledger.listCryptoSessionStates(
        { status: statuses, alerted_at: null },
        { take: limit, order: { updated_at: "ASC", id: "ASC" } }
      ),
    paymentOfSession: async (sessionId) => {
      const [payment] = await paymentModule.listPayments(
        { payment_session_id: sessionId } as never,
        { select: ["id", "canceled_at", "captured_at"], relations: ["captures"], take: 1 }
      )
      return payment
        ? {
            id: payment.id,
            canceled_at: payment.canceled_at as Date | string | null | undefined,
            captured_at: payment.captured_at as Date | string | null | undefined,
            captures: payment.captures?.length ?? 0,
          }
        : null
    },
    listCanceledPaymentOrders: async (sinceIso) => {
      const payments = await paymentModule.listPayments(
        {
          provider_id: CRYPTO_PAYMENT_PROVIDER_ID,
          captured_at: null,
          canceled_at: { $ne: null },
          created_at: { $gte: sinceIso },
        } as never,
        {
          select: ["id", "payment_session_id", "payment_collection_id", "data"],
          relations: ["captures"],
          take: 200,
          order: { created_at: "ASC" },
        }
      )
      // PaymentDTO does not declare the foreign keys selected above.
      const candidates = (
        payments as unknown as Array<{
          id: string
          payment_session_id?: string | null
          payment_collection_id?: string | null
          data?: Record<string, unknown> | null
          captures?: unknown[] | null
        }>
      ).filter(
        (
          p
        ): p is {
          id: string
          payment_session_id: string
          payment_collection_id?: string | null
          data?: Record<string, unknown> | null
        } => Boolean(!p.captures?.length && p.payment_session_id)
      )
      const collectionIds = [
        ...new Set(candidates.map((p) => p.payment_collection_id).filter((id): id is string => Boolean(id))),
      ]
      if (!collectionIds.length) {
        return []
      }
      const { data } = await query.graph({
        entity: "payment_collection",
        fields: ["id", "order.id", "order.status", "cart.id"],
        filters: { id: collectionIds },
      })
      const openOrder = new Map<string, { order_id: string; cart_id: string | null }>()
      for (const c of data as Array<{
        id: string
        order?: { id?: string; status?: string | null } | null
        cart?: { id?: string } | null
      }>) {
        if (c.order?.id && c.order.status !== "canceled") {
          openOrder.set(c.id, { order_id: c.order.id, cart_id: c.cart?.id ?? null })
        }
      }
      const found: CanceledPaymentOrder[] = []
      for (const p of candidates) {
        const open = p.payment_collection_id ? openOrder.get(p.payment_collection_id) : undefined
        if (open) {
          found.push({
            payment_id: p.id,
            payment_session_id: p.payment_session_id,
            payment_collection_id: p.payment_collection_id ?? null,
            order_id: open.order_id,
            cart_id: open.cart_id,
            ...transferOf(p.data),
          })
        }
      }
      return found
    },
    findState: (sessionId) => findState(ledger, sessionId),
    createState: (sessionId, patch) =>
      ledger.createCryptoSessionStates({ payment_session_id: sessionId, ...patch }),
  })
}

export const config = {
  name: "recheck-crypto-payments",
  schedule: "*/2 * * * *",
}
