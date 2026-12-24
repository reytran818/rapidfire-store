import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { capturePaymentWorkflow } from "@medusajs/medusa/core-flows"
import { STAFF_ACTION_EVENT } from "../../../lib/email/staff-alerts"
import { CRYPTO_PAYMENT_PROVIDER_ID } from "../../../lib/payment-providers"
import { type KnexLike, rowsOf } from "../../../lib/inventory/ledger-store"
import { loadCryptoConfig } from "./config"
import { withPaymentCaptureLock } from "../../../workflows/loyalty/order-payment-lock"
import {
  type CaptureCandidate,
  type CaptureDeps,
  type CaptureOutcome,
  captureVerifiedPayment,
  CRYPTO_CAPTURE_BY,
  CRYPTO_CAPTURE_FAILED_KIND,
  sessionIdOf,
  sweepVerifiedCryptoCaptures,
  type SweepOptions,
  type SweepSummary,
} from "./capture"

// Wires lib/capture.ts to Medusa: the payment rows (raw SQL, the payment and
// order tables are read-only here), the locking module, capturePaymentWorkflow and
// the staff alert. Used by the order.placed subscriber, the job and the backfill script.
//
// Capture needs the Redis locking module: the in-memory lock only serialises callers inside
// one process, and the subscriber, the job and the script run in different ones. Production
// refuses to boot without REDIS_URL (medusa-config.ts), which is what registers locking-redis.
// A caller that cannot get the lock in time is skipped (summary.locked) and retried on the
// next run, with no failure and no staff alert.

export const CANDIDATE_SELECT = `
  select p.id, p.provider_id, coalesce(p.raw_amount ->> 'value', p.amount::text) as amount,
         p.captured_at, p.canceled_at, p.data, p.created_at,
         o.id as order_id, o.status as order_status
    from payment p
    join order_payment_collection opc on opc.payment_collection_id = p.payment_collection_id and opc.deleted_at is null
    join "order" o on o.id = opc.order_id and o.deleted_at is null`

function toCandidate(row: Record<string, unknown>): CaptureCandidate {
  return {
    id: String(row.id),
    provider_id: String(row.provider_id),
    amount: row.amount,
    captured_at: row.captured_at ?? null,
    canceled_at: row.canceled_at ?? null,
    data: row.data ?? null,
    order_id: (row.order_id as string | null) ?? null,
    order_status: (row.order_status as string | null) ?? null,
    created_at: row.created_at,
  }
}

export type CandidateFilter = { orderId: string | null; createdAfter: Date | null; limit: number; offset?: number }

/** The list query and its bindings. Pure, so a unit test can read the SQL; check-reports-sql.ts runs it. */
export function buildCandidateListQuery(filter: CandidateFilter): { sql: string; bindings: unknown[] } {
  const bindings: unknown[] = [CRYPTO_PAYMENT_PROVIDER_ID]
  let where = `where p.provider_id = ? and p.captured_at is null and p.canceled_at is null and p.deleted_at is null
           and o.status <> 'canceled'`
  if (filter.orderId) {
    where += " and o.id = ?"
    bindings.push(filter.orderId)
  }
  if (filter.createdAfter) {
    where += " and p.created_at >= ?"
    bindings.push(filter.createdAfter)
  }
  bindings.push(filter.limit, filter.offset ?? 0)
  return { sql: `${CANDIDATE_SELECT} ${where} order by p.created_at asc, p.id asc limit ? offset ?`, bindings }
}

/** The single-payment load query (read again under the lock). */
export const LOAD_CANDIDATE_SQL = `${CANDIDATE_SELECT} where p.id = ? limit 1`

export async function listCaptureCandidates(db: KnexLike, filter: CandidateFilter): Promise<CaptureCandidate[]> {
  const { sql, bindings } = buildCandidateListQuery(filter)
  return rowsOf(await db.raw(sql, bindings)).map(toCandidate)
}

export async function loadCaptureCandidate(db: KnexLike, paymentId: string): Promise<CaptureCandidate | null> {
  const rows = rowsOf(await db.raw(LOAD_CANDIDATE_SQL, [paymentId]))
  return rows[0] ? toCandidate(rows[0]) : null
}

function captureDeps(container: MedusaContainer): CaptureDeps {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const db = container.resolve<KnexLike>(ContainerRegistrationKeys.PG_CONNECTION)
  const locking = container.resolve(Modules.LOCKING)
  const eventBus = container.resolve(Modules.EVENT_BUS)
  const { signingSecret } = loadCryptoConfig(process.env)

  return {
    secret: signingSecret,
    lock: (key, fn) => locking.execute(key, fn, { timeout: 10, expire: 60 }),
    listCandidates: (filter) => listCaptureCandidates(db, filter),
    load: (paymentId) => loadCaptureCandidate(db, paymentId),
    capture: async (paymentId) => {
      await withPaymentCaptureLock(container, paymentId, () => capturePaymentWorkflow(container).run({
        input: { payment_id: paymentId, captured_by: CRYPTO_CAPTURE_BY },
      }))
    },
    alertFailure: async (candidate, error) => {
      await eventBus.emit({
        name: STAFF_ACTION_EVENT,
        data: {
          kind: CRYPTO_CAPTURE_FAILED_KIND,
          payment_session_id: sessionIdOf(candidate),
          cart_id: null,
          order_id: candidate.order_id,
          reason: `The verified crypto payment could not be captured (${error.message}). It is retried automatically; the order stays unpaid until it is captured.`,
        },
      })
    },
    log: (line) => logger.error(line),
  }
}

export async function sweepCryptoCaptures(
  container: MedusaContainer,
  options: Omit<SweepOptions, "limit"> & { limit?: number }
): Promise<SweepSummary> {
  return sweepVerifiedCryptoCaptures(captureDeps(container), { ...options, limit: options.limit ?? 200 })
}

/**
 * Staff "capture now" for ONE payment (admin route). Same rule and lock as the automatic capture: only a payment whose
 * on-chain verification the server signed is captured, in full (the payment amount = the order total), once. A payment that
 * is not verified is "not_due", never captured on a person's word.
 */
export async function captureOneCryptoPayment(container: MedusaContainer, paymentId: string): Promise<CaptureOutcome> {
  return captureVerifiedPayment(captureDeps(container), paymentId)
}
