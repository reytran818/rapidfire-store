// Pure rules for back-in-stock requests and reorder reminders (no Medusa imports, unit tested).
// Email is the only channel; SMS is never used for either.

export const DAY_MS = 86_400_000

/** A back-in-stock request stays live this long after it is confirmed. */
export const STOCK_ALERT_TTL_DAYS = 90
/** At most this many back-in-stock emails per address per day (across all products). */
export const STOCK_ALERT_DAILY_LIMIT = 3
/** Back-in-stock emails one run of the job may send (every 15 minutes): the rest wait. Bounds the burst after the switch is turned back on. */
export const STOCK_ALERT_MAX_PER_RUN = 100
/** A customer needs at least this many purchases of a product before a reminder is estimated. */
export const REORDER_MIN_PURCHASES = 2
/** Gaps outside this range are not a repeat-buy rhythm: no reminder. */
export const REORDER_MIN_INTERVAL_DAYS = 7
export const REORDER_MAX_INTERVAL_DAYS = 365
/** The reminder goes out this many days before the estimated due date (and not after it). */
export const REORDER_LEAD_DAYS = 3
/** One reorder reminder per customer per this many days. */
export const REORDER_COOLDOWN_DAYS = 7

export function stockAlertExpiry(nowMs: number): Date {
  return new Date(nowMs + STOCK_ALERT_TTL_DAYS * DAY_MS)
}

export function isStockAlertLive(
  row: { status: string; expires_at?: Date | string | null },
  nowMs: number
): boolean {
  if (row.status !== "active" || !row.expires_at) return false
  return new Date(row.expires_at).getTime() > nowMs
}

export type ReorderEstimate = {
  /** Median days between purchases of this product. */
  intervalDays: number
  /** Last purchase plus the interval, in ms since the epoch. */
  dueAtMs: number
}

/**
 * Estimates when a customer will want the same product again from the times they bought it. Orders on the
 * same calendar day (UTC) count as one purchase. The median gap is used so one long pause does not move the
 * estimate. Returns null when there are too few purchases or the rhythm is outside the reminder range.
 */
export function estimateReorderInterval(purchaseTimesMs: number[]): ReorderEstimate | null {
  const dayStarts = [...new Set(purchaseTimesMs.map((t) => Math.floor(t / DAY_MS)))].sort((a, b) => a - b)
  if (dayStarts.length < REORDER_MIN_PURCHASES) return null
  const gaps: number[] = []
  for (let i = 1; i < dayStarts.length; i += 1) {
    gaps.push(dayStarts[i] - dayStarts[i - 1])
  }
  gaps.sort((a, b) => a - b)
  const mid = Math.floor(gaps.length / 2)
  const median = gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2
  if (median < REORDER_MIN_INTERVAL_DAYS || median > REORDER_MAX_INTERVAL_DAYS) return null
  const last = dayStarts[dayStarts.length - 1] * DAY_MS
  return { intervalDays: median, dueAtMs: last + median * DAY_MS }
}

/** True from REORDER_LEAD_DAYS before the due date up to the due date itself. */
export function isReorderWindow(dueAtMs: number, nowMs: number): boolean {
  return nowMs >= dueAtMs - REORDER_LEAD_DAYS * DAY_MS && nowMs <= dueAtMs
}
