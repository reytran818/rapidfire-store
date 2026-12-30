import type { ILockingModule, IPaymentModuleService, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { cancelUnpaidCashAppOrderWorkflow } from "../workflows/cancel-unpaid-cashapp-order"
import { CANCELED_PAYMENT_LOOKBACK_MS, CashAppConfig, loadCashAppConfig } from "./config"
import { autoCancelHoursFor, reportedGraceHoursFor } from "./hours"
import { AutoCancelDecision, decideAutoCancel, orderPaymentCancelBlock } from "./decisions"
import { LoadedCashApp, loadCashAppByPayment } from "./load"
import { CASHAPP_PROVIDER_ID } from "./session"

export type AutoCancelSummary = {
  checked: number
  canceled: Array<{
    order_id: string
    display_id: number | null
    reference: string | null
    reason: "unpaid" | "payment_canceled"
  }>
  waiting: number
  waiting_reported: Array<{ order_id: string; reference: string | null; due_at: string }>
  needs_staff: Array<{ order_id: string; reference: string | null; reason: string }>
  errors: Array<{ payment_id: string; message: string }>
  window_hours: number
  dry_run: boolean
}

/** The lock the staff capture and cancel routes hold for a payment. */
export const cashAppPaymentLockKey = (paymentId: string) => `cashapp-payment:${paymentId}`

export const NEEDS_STAFF_PREFIX = "UNPAID CASH APP ORDER NEEDS STAFF ACTION"

const NEEDS_STAFF_REASONS: Record<string, string> = {
  has_fulfillment: "is overdue but has a fulfillment",
  has_capture: "has a capture row (partially or fully paid) and must not be canceled as unpaid",
  has_authorization: "has another authorized payment and must not be canceled as unpaid",
}

export function decisionFor(
  loaded: LoadedCashApp,
  config: Pick<CashAppConfig, "autoCancelHours" | "reportedGraceHours" | "autoCancelChange" | "reportedGraceChange">,
  now: Date
): AutoCancelDecision | null {
  const { order, payment, record } = loaded
  if (!order) {
    return null
  }
  // A report extends the deadline only when it was allowed to (the buyer had no
  // other open unpaid Cash App order at the time).
  const reportedAt =
    record?.customer_reported_at && !record.report_grace_denied ? new Date(record.customer_reported_at) : null
  const decision = decideAutoCancel({
    placedAt: new Date(order.created_at),
    now,
    windowHours: autoCancelHoursFor(config, order.created_at),
    reportedGraceHours: reportedGraceHoursFor(config, order.created_at),
    reportedAt,
    payment,
    orderStatus: order.status,
    activeFulfillments: order.active_fulfillments,
  })
  const block = orderPaymentCancelBlock(payment.id, order.payments)
  if (block && (decision.action === "cancel" || decision.action === "needs_staff")) {
    return { action: "needs_staff", reason: block, due_at: decision.due_at }
  }
  return decision
}

type Deps = {
  load: (paymentId: string) => Promise<LoadedCashApp>
  cancel: (paymentId: string, reason: string) => Promise<void>
  withLock: <T>(paymentId: string, fn: () => Promise<T>) => Promise<T>
  listOpen: () => Promise<string[]>
  listCanceled: (since: Date) => AsyncIterable<string> | Promise<string[]>
  logger: { info(m: string): void; warn(m: string): void; error(m: string): void }
}

/**
 * Cancels Cash App orders still unpaid CASHAPP_AUTO_CANCEL_HOURS (default 48)
 * after they were placed, through cancelOrderWorkflow (stock reservations are
 * released, the uncaptured payment is canceled). A customer who reported
 * paying gets CASHAPP_REPORTED_GRACE_HOURS (default 24) more so staff can
 * match the payment. Open orders whose Cash App payment is already canceled
 * are cancelled at once. Every cancellation is logged and audited.
 *
 * Each order is decided and cancelled while holding the same per-payment lock
 * as staff "Mark paid" / "Cancel unpaid", on state re-read inside the lock, so
 * a capture that lands meanwhile is never undone. Any capture row (partial
 * captures too) on any payment, or another authorized payment, means "do not
 * cancel": it is logged for staff.
 */
export async function runCashAppAutoCancel(
  container: MedusaContainer,
  options: { now?: Date; limit?: number; dryRun?: boolean; deps?: Partial<Deps> } = {}
): Promise<AutoCancelSummary> {
  const config = loadCashAppConfig(process.env)
  const now = options.now ?? new Date()
  const limit = options.limit ?? 50
  const dryRun = options.dryRun ?? false
  const deps = { ...defaultDeps(container), ...options.deps }
  const { logger } = deps

  const summary: AutoCancelSummary = {
    checked: 0,
    canceled: [],
    waiting: 0,
    waiting_reported: [],
    needs_staff: [],
    errors: [],
    window_hours: config.autoCancelHours,
    dry_run: dryRun,
  }

  async function* candidates() {
    yield* await deps.listOpen()
    yield* await deps.listCanceled(new Date(now.getTime() - CANCELED_PAYMENT_LOOKBACK_MS))
  }
  const seen = new Set<string>()

  for await (const id of candidates()) {
    if (summary.canceled.length >= limit) {
      break
    }
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    summary.checked++
    try {
      // Cheap pre-check outside the lock: most rows are simply not due yet.
      const preview = decisionFor(await deps.load(id), config, now)
      if (!preview || preview.action === "skip") {
        continue
      }
      if (preview.action === "wait") {
        summary.waiting++
        continue
      }

      await deps.withLock(id, async () => {
        // Re-read inside the lock: staff may have captured or canceled meanwhile.
        const loaded = await deps.load(id)
        const decision = decisionFor(loaded, config, now)
        const order = loaded.order
        if (!decision || !order) {
          return
        }
        const reference = loaded.payment.reference ?? loaded.record?.reference ?? null
        if (decision.action === "cancel") {
          if (!dryRun) {
            await deps.cancel(
              loaded.payment.id,
              decision.reason === "payment_canceled"
                ? "Order was open but its Cash App payment was already canceled"
                : `Unpaid ${autoCancelHoursFor(config, order.created_at)} h after the order was placed`
            )
            logger.info(
              decision.reason === "payment_canceled"
                ? `[cashapp-auto-cancel] canceled order ${order.id} (#${order.display_id ?? "?"}, ${reference ?? "no reference"}): its Cash App payment ${loaded.payment.id} was already canceled; stock reservations released`
                : `[cashapp-auto-cancel] canceled unpaid Cash App order ${order.id} (#${order.display_id ?? "?"}, ${reference ?? "no reference"}); stock reservations released`
            )
          }
          summary.canceled.push({
            order_id: order.id,
            display_id: order.display_id,
            reference,
            reason: decision.reason,
          })
        } else if (decision.action === "wait_reported") {
          summary.waiting_reported.push({ order_id: order.id, reference, due_at: decision.due_at.toISOString() })
        } else if (decision.action === "needs_staff") {
          logger.warn(
            `[cashapp-auto-cancel] ${NEEDS_STAFF_PREFIX}: order ${order.id} (${reference ?? "no reference"}, payment ${loaded.payment.id}) ${NEEDS_STAFF_REASONS[decision.reason]}`
          )
          summary.needs_staff.push({ order_id: order.id, reference, reason: decision.reason })
        } else if (decision.action === "wait") {
          summary.waiting++
        }
      })
    } catch (error) {
      const message = (error as Error).message
      logger.error(`[cashapp-auto-cancel] payment ${id}: ${message}`)
      summary.errors.push({ payment_id: id, message })
    }
  }

  if (summary.waiting_reported.length) {
    logger.info(
      `[cashapp-auto-cancel] ${summary.waiting_reported.length} overdue order(s) where the customer reported paying are waiting for staff to match the payment`
    )
  }
  return summary
}

function defaultDeps(container: MedusaContainer): Deps {
  // Resolved on use, so tests can replace every dependency without a container.
  const log = () => container.resolve(ContainerRegistrationKeys.LOGGER)
  return {
    logger: {
      info: (m) => log().info(m),
      warn: (m) => log().warn(m),
      error: (m) => log().error(m),
    },
    load: (paymentId) => loadCashAppByPayment(container, paymentId),
    cancel: async (paymentId, reason) => {
      await cancelUnpaidCashAppOrderWorkflow(container).run({
        input: { payment_id: paymentId, auto: true, actor_id: null, reason },
      })
    },
    withLock: (paymentId, fn) => {
      const locking: ILockingModule = container.resolve(Modules.LOCKING)
      return locking.execute(cashAppPaymentLockKey(paymentId), fn, { timeout: 15 })
    },
    listOpen: async () => {
      const paymentModule: IPaymentModuleService = container.resolve(Modules.PAYMENT)
      const rows = await paymentModule.listPayments(
        { provider_id: CASHAPP_PROVIDER_ID, captured_at: null, canceled_at: null } as never,
        { select: ["id"], take: 500, order: { created_at: "ASC" } }
      )
      return rows.map((r) => r.id)
    },
    // Page past finished orders as well as actionable ones. The cursor uses both
    // creation time and id so tied timestamps cannot strand later candidates.
    // This read window is separate from the number of orders canceled per run.
    listCanceled: async function* (since) {
      const paymentModule: IPaymentModuleService = container.resolve(Modules.PAYMENT)
      let cursor: { id: string; created_at: Date } | undefined
      while (true) {
        const rows = await paymentModule.listPayments(
          {
            provider_id: CASHAPP_PROVIDER_ID,
            captured_at: null,
            canceled_at: { $ne: null },
            created_at: { $gte: since },
            ...(cursor ? { $or: [
              { created_at: { $gt: cursor.created_at } },
              { created_at: cursor.created_at, id: { $gt: cursor.id } },
            ] } : {}),
          } as never,
          { select: ["id", "created_at"], take: 500, order: { created_at: "ASC", id: "ASC" } }
        )
        for (const row of rows) {
          yield row.id
        }
        if (rows.length < 500) {
          return
        }
        const last = rows[rows.length - 1]
        if (!last.created_at) {
          throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Cash App recovery candidate has no creation time")
        }
        cursor = { id: last.id, created_at: new Date(last.created_at) }
      }
    },
  }
}
