import { summarize } from "../summarize"
import type { OrderFact } from "../types"
import { weekKeyOf, type Week } from "./weeks"

// Pure flywheel metrics: facts in, one point per week out. No database, no clock.

export type MetricUnit = "percent" | "cents" | "hours" | "count"
export type MetricStatus = "ok" | "no_data" | "tracking_off" | "windows_off" | "not_recorded"

export type Point = {
  week: string
  /** Null when the week has nothing to measure (never 0 for "no data"). */
  value: number | null
  /** Second figure where a metric has one (the 90th percentile for dispatch). */
  secondary: number | null
  numerator: number | null
  denominator: number | null
  /** Why a null value is not simply "no data". */
  reason?: "not_kept" | "no_sends"
}

export type Metric = {
  id: string
  label: string
  definition: string
  unit: MetricUnit
  status: MetricStatus
  note: string | null
  points: Point[]
}

const empty = (week: string): Point => ({ week, value: null, secondary: null, numerator: null, denominator: null })

const ratio = (week: string, num: number, den: number): Point =>
  den > 0 ? { week, value: num / den, secondary: null, numerator: num, denominator: den } : empty(week)

function finish(base: Omit<Metric, "status" | "note">, status?: MetricStatus, note: string | null = null): Metric {
  const anyData = base.points.some((p) => p.value !== null || p.reason === "no_sends")
  return { ...base, status: status ?? (anyData ? "ok" : "no_data"), note }
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** Nearest-rank percentile, p in (0, 1]. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null
  const s = [...values].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]
}

const bucket = <T>(weeks: readonly Week[], items: readonly T[], at: (t: T) => string | Date): Map<string, T[]> => {
  const map = new Map<string, T[]>(weeks.map((w) => [w.key, []]))
  for (const item of items) map.get(weekKeyOf(at(item)))?.push(item)
  return map
}

// 1. Conversion --------------------------------------------------------------------------------------------------

export type VisitorWeek = { week: string; visitors: number; buyers: number }

export function conversionMetric(
  weeks: readonly Week[],
  rows: readonly VisitorWeek[],
  trackingEnabled: boolean,
  /** First Los Angeles day whose events are still complete (today minus retention). Earlier days were purged. */
  keptFrom?: string
): Metric {
  const byWeek = new Map(rows.map((r) => [r.week, r]))
  const notKept = (w: Week) => keptFrom !== undefined && w.from < keptFrom
  const points = weeks.map((w): Point => {
    // A week with any purged day would give a ratio from partial data, so it is not shown at all.
    if (notKept(w)) return { ...empty(w.key), reason: "not_kept" }
    const r = byWeek.get(w.key)
    return r ? ratio(w.key, Math.min(r.buyers, r.visitors), r.visitors) : empty(w.key)
  })
  const anyVisitors = rows.some((r) => r.visitors > 0)
  const purged = weeks.some(notKept)
  const purgeNote = purged ? `Weeks starting before ${keptFrom} are not shown: visitor events are only kept for a limited time, so those weeks are incomplete.` : null
  return finish(
    {
      id: "conversion",
      label: "Conversion",
      unit: "percent",
      definition:
        "Visitors (browsers, not people) who placed an order in the week, divided by all visitors that week. From the visitor tables; bots are not counted. Tester orders are not separated out. Erasing a customer deletes their visitor rows, so a closed week can fall.",
      points,
    },
    !anyVisitors && !trackingEnabled ? "tracking_off" : undefined,
    !anyVisitors && !trackingEnabled ? "Visitor tracking is off, so nothing is being counted." : purgeNote
  )
}

// 2 and 3. Repeat rate and average order value: the sales report's own counted-sale rules ------------------------

export function salesMetrics(weeks: readonly Week[], facts: readonly OrderFact[]): { repeat: Metric; aov: Metric; orders: Metric } {
  const repeat: Point[] = []
  const aov: Point[] = []
  const orders: Point[] = []
  for (const w of weeks) {
    // Same call the sales report makes for this range with its default options.
    const s = summarize(facts, { from: w.from, to: w.to, include_legacy: true, exclude_testers: true })
    const n = s.counted.orders
    repeat.push(ratio(w.key, s.customers.repeat_orders, n))
    aov.push(n > 0 ? { week: w.key, value: s.counted.aov_cents, secondary: null, numerator: s.counted.revenue_cents, denominator: n } : empty(w.key))
    orders.push(n > 0 ? { week: w.key, value: n, secondary: null, numerator: null, denominator: null } : empty(w.key))
  }
  return {
    repeat: finish({
      id: "repeat_rate",
      label: "Repeat rate",
      unit: "percent",
      definition:
        "Paid orders from a buyer who had an earlier paid order (imported history counts), divided by all paid orders placed in the week. Canceled orders, drafts and testers are left out, as in the sales report.",
      points: repeat,
    }),
    aov: finish({
      id: "aov",
      label: "Average order value",
      unit: "cents",
      definition:
        "Revenue (paid, not canceled orders, less refunds) divided by those orders, by the Los Angeles day the order was placed. Testers left out, imported orders included: the sales report's default.",
      points: aov,
    }),
    orders: finish({
      id: "paid_orders",
      label: "Paid orders",
      unit: "count",
      definition: "Counted orders placed in the week (the denominator of the two rows above).",
      points: orders,
    }),
  }
}

// 4. Delivered on time ----------------------------------------------------------------------------------------------

export type DeliveredRow = { delivered_at: string; window_end: string }

export function onTimeMetric(weeks: readonly Week[], rows: readonly DeliveredRow[], windowsEnabled: boolean): Metric {
  const grouped = bucket(weeks, rows, (r) => r.delivered_at)
  const points = weeks.map((w) => {
    const list = grouped.get(w.key) ?? []
    const onTime = list.filter((r) => Date.parse(r.delivered_at) <= Date.parse(r.window_end)).length
    return ratio(w.key, onTime, list.length)
  })
  const off = !windowsEnabled && rows.length === 0
  return finish(
    {
      id: "on_time",
      label: "Delivered on time",
      unit: "percent",
      definition:
        "Orders delivered no later than the end of the window the shopper booked, divided by orders delivered, by the week of delivery. Orders with no booked window are not measured.",
      points,
    },
    off ? "windows_off" : undefined,
    off ? "Delivery windows are off, so no delivery has a promised window." : null
  )
}

// 5. Order to dispatch ----------------------------------------------------------------------------------------------

export type DispatchRow = { captured_at: string; shipped_at: string }

export function dispatchMetric(weeks: readonly Week[], rows: readonly DispatchRow[]): Metric {
  const grouped = bucket(weeks, rows, (r) => r.shipped_at)
  const points = weeks.map((w) => {
    const hours = (grouped.get(w.key) ?? [])
      .map((r) => (Date.parse(r.shipped_at) - Date.parse(r.captured_at)) / 3_600_000)
      .filter((h) => Number.isFinite(h) && h >= 0)
    if (hours.length === 0) return empty(w.key)
    return { week: w.key, value: median(hours), secondary: percentile(hours, 0.9), numerator: null, denominator: hours.length }
  })
  return finish({
    id: "dispatch",
    label: "Order to dispatch",
    unit: "hours",
    definition:
      "Median hours (and 90th percentile, shown as p90) from the first payment capture to the first shipment created, by the week of shipment. Imported, canceled and tester orders are left out.",
    points,
  })
}

// 6. Out of stock and lost demand ---------------------------------------------------------------------------------

export type StockDay = { day: string; total: number; out: number }

export function outOfStockMetric(weeks: readonly Week[], days: readonly StockDay[], live: { sizes: number; out: number } | null): Metric {
  const points = weeks.map((w) => {
    const inWeek = days.filter((d) => d.day >= w.from && d.day <= w.to && d.total > 0)
    if (inWeek.length === 0) return empty(w.key)
    const last = inWeek.reduce((a, b) => (b.day > a.day ? b : a))
    return ratio(w.key, last.out, last.total)
  })
  const liveNote = live && live.sizes > 0 ? `Right now ${live.out} of ${live.sizes} published sizes cannot be sold.` : null
  return finish(
    {
      id: "out_of_stock",
      label: "Out of stock",
      unit: "percent",
      definition:
        "Stock items (a shared pool is one item) with nothing available, divided by stock items of published products, on the last night of the week the nightly check ran. The current size count below is live, from the same rule as the Low stock page.",
      points,
    },
    undefined,
    liveNote
  )
}

export type SearchDay = { day: string; count: number }

export function lostSearchMetric(weeks: readonly Week[], days: readonly SearchDay[]): Metric {
  const points = weeks.map((w) => {
    const inWeek = days.filter((d) => d.day >= w.from && d.day <= w.to)
    if (inWeek.length === 0) return empty(w.key)
    return { week: w.key, value: inWeek.reduce((a, d) => a + d.count, 0), secondary: null, numerator: null, denominator: null }
  })
  return finish({
    id: "lost_searches",
    label: "Lost-demand searches",
    unit: "count",
    definition: "Searches that found two products or fewer (or only partial matches), summed over the week. Query text is not shown here.",
    points,
  })
}

// 7. Customer reply time --------------------------------------------------------------------------------------------

export type NoteRow = { target_id: string; kind: string; created_at: string }

/**
 * Hours from a note of kind `customer_message` to the first later staff or agent note on the same order.
 * Notes are not given that kind by anything today, so this reports "not recorded" until a source writes them.
 */
export function replyMetric(weeks: readonly Week[], notes: readonly NoteRow[]): Metric {
  const recorded = notes.some((n) => n.kind === "customer_message")
  const byOrder = new Map<string, NoteRow[]>()
  for (const n of notes) byOrder.set(n.target_id, [...(byOrder.get(n.target_id) ?? []), n])
  const replies: Array<{ replied_at: string; hours: number }> = []
  for (const list of byOrder.values()) {
    list.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    let waiting: number | null = null
    for (const n of list) {
      const t = Date.parse(n.created_at)
      if (n.kind === "customer_message") {
        if (waiting === null) waiting = t
      } else if (n.kind !== "system" && n.kind !== "stock_ok" && waiting !== null) {
        replies.push({ replied_at: n.created_at, hours: (t - waiting) / 3_600_000 })
        waiting = null
      }
    }
  }
  const grouped = bucket(weeks, replies, (r) => r.replied_at)
  const points = weeks.map((w) => {
    const hours = (grouped.get(w.key) ?? []).map((r) => r.hours)
    if (hours.length === 0) return empty(w.key)
    return { week: w.key, value: median(hours), secondary: percentile(hours, 0.9), numerator: null, denominator: hours.length }
  })
  return finish(
    {
      id: "reply_time",
      label: "Customer reply time",
      unit: "hours",
      definition:
        "Median hours from an order note marked as a customer message to the first staff or agent note after it, by the week of the reply. Only recorded messages count; nothing is estimated.",
      points,
    },
    recorded ? undefined : "not_recorded",
    recorded ? null : "Customer messages are not recorded anywhere yet (order notes are staff-only), so there is nothing to time."
  )
}

// 8. Unsubscribes and complaints -------------------------------------------------------------------------------------

export type SuppressionRow = { created_at: string; reason: string }

export function unsubscribeMetric(
  weeks: readonly Week[],
  sent: readonly string[],
  suppressions: readonly SuppressionRow[],
  welcomeIncluded = false
): Metric {
  const sentBy = bucket(weeks, sent, (s) => s)
  const supBy = bucket(weeks, suppressions.filter((s) => s.reason === "unsubscribed" || s.reason === "complaint"), (s) => s.created_at)
  const points = weeks.map((w): Point => {
    const num = (supBy.get(w.key) ?? []).length
    const den = (sentBy.get(w.key) ?? []).length
    // Unsubscribes with nothing sent are real: keep the count, show no rate.
    if (den === 0 && num > 0) return { week: w.key, value: null, secondary: null, numerator: num, denominator: 0, reason: "no_sends" }
    return ratio(w.key, num, den)
  })
  return finish({
    id: "unsubscribe_rate",
    label: "Unsubscribe and complaint rate",
    unit: "percent",
    definition:
      "Addresses added to the suppression list as unsubscribed or complaint in the week, divided by marketing emails successfully sent that week (abandoned-cart reminders" + (welcomeIncluded ? ", and the welcome email while a promotion code is set; known limit: sent emails do not record whether they carried the code, so welcome emails sent before the code was set, or after it was removed, are counted by today's setting" : "") + "). The list also holds people who left from the preferences page, so the rate can pass 100% in a week with few sends. A week with unsubscribes and no sends shows the count only. Order and account email is not counted. The list is a current list, not a log: a person who confirms marketing again is taken off it, and a complaint or bounce cleared by staff drops out too, so a closed week's count can fall after the fact.",
    points,
  })
}
