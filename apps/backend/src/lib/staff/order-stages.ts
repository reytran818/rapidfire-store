import { isCashAppProviderId } from "../../modules/cashapp-payment/lib/session"
import { isOrderPaid, type GuardedPayment } from "../../modules/cashapp-payment/lib/fulfillment-guard"
import { CRYPTO_PAYMENT_PROVIDER_ID } from "../payment-providers"

// "What needs a human, and for how long": counts and oldest age per order stage, for the desk and for packing.
// Legacy pure classification helpers (tested). The live report uses the corrected loader exported below.

export const STAGES = ["unpaid_cash_app", "crypto_awaiting_capture", "payment_awaiting_capture", "payment_missing", "paid_not_fulfilled", "fulfilled_not_shipped"] as const
export type Stage = (typeof STAGES)[number]

export const STAGE_ID_LIST_MAX = 50

export type StageInput = {
  id: string
  number: string
  /** Placement time. */
  created_at: string
  /** Latest non-canceled capture time. */
  paid_at: string | null
  /** Oldest creation time of a fulfillment that is neither shipped nor canceled. */
  oldest_unshipped_at: string | null
  unfulfilled_units: number
  total: unknown
  payments: GuardedPayment[]
}

/** The time this order started waiting in a stage. */
export type StageEntry = { stage: Stage; since: string }

const isLive = (p: GuardedPayment) => !p.canceled_at
const amountOf = (p: GuardedPayment) => {
  const raw = p.raw_amount ?? p.amount
  return Number(raw && typeof raw === "object" && "value" in raw ? (raw as { value: unknown }).value : raw)
}

/**
 * The stages an order is waiting in. A payment still waiting for its capture puts the order in ONE payment stage (Cash App,
 * crypto, other) and nothing else: it must not ship. A paid order can be in "paid not fulfilled" (units left to fulfil)
 * and in "fulfilled not shipped" (a fulfillment waits to be marked shipped) at once.
 */
export function stagesOf(order: StageInput): StageEntry[] {
  const waiting = order.payments.find((p) => isLive(p) && !p.captured_at && amountOf(p) > 0)
  if (waiting) {
    const stage: Stage = isCashAppProviderId(waiting.provider_id)
      ? "unpaid_cash_app"
      : waiting.provider_id === CRYPTO_PAYMENT_PROVIDER_ID
        ? "crypto_awaiting_capture"
        : "payment_awaiting_capture"
    return [{ stage, since: order.created_at }]
  }
  if (!isOrderPaid({ total: order.total, payment_collections: [{ payments: order.payments }] })) {
    return [{ stage: "payment_missing", since: order.created_at }]
  }
  const out: StageEntry[] = []
  if (order.unfulfilled_units > 0) {
    out.push({ stage: "paid_not_fulfilled", since: order.paid_at ?? order.created_at })
  }
  if (order.oldest_unshipped_at) {
    out.push({ stage: "fulfilled_not_shipped", since: order.oldest_unshipped_at })
  }
  return out
}

export type StageSummary = {
  stage: Stage
  count: number
  oldest_age_hours: number | null
  oldest_order_id: string | null
  oldest_number: string | null
  /** Orders over the older_than_hours line (all of them when no line was given), oldest first, capped. */
  orders: Array<{ id: string; number: string; age_hours: number }>
}

const hoursBetween = (from: string, now: Date) => Math.max(0, Math.round(((now.getTime() - new Date(from).getTime()) / 3_600_000) * 10) / 10)

/** Counts and oldest age per stage. With `olderThanHours`, count and list only orders at least that old. Pure. */
export function summarizeStages(orders: StageInput[], now: Date, olderThanHours?: number | null): StageSummary[] {
  const buckets = new Map<Stage, Array<{ id: string; number: string; age: number }>>(STAGES.map((s) => [s, []]))
  for (const order of orders) {
    for (const entry of stagesOf(order)) {
      buckets.get(entry.stage)!.push({ id: order.id, number: order.number, age: hoursBetween(entry.since, now) })
    }
  }
  return STAGES.map((stage) => {
    const all = (buckets.get(stage) ?? []).filter((o) => olderThanHours == null || o.age >= olderThanHours).sort((a, b) => b.age - a.age || a.id.localeCompare(b.id))
    return {
      stage,
      count: all.length,
      oldest_age_hours: all[0]?.age ?? null,
      oldest_order_id: all[0]?.id ?? null,
      oldest_number: all[0]?.number ?? null,
      orders: all.slice(0, STAGE_ID_LIST_MAX).map((o) => ({ id: o.id, number: o.number, age_hours: o.age })),
    }
  })
}

// Legacy loader name now returns StagedOrder rows from the corrected report, not StageInput rows.
export { loadOrderStages as loadStageInputs } from "../packing/stages"
