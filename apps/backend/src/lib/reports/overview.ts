import { BUSINESS_TZ } from "../visitor-tracking/config"
import { shiftDay } from "./range"
import { daysBetween, type RevenueMovement } from "./summarize"
import type { DayRow, OrderFact } from "./types"
import type { TopRow } from "./facts"
import { prettifySlug } from "../recommendations/normalize"

// Pure helpers for the admin Dashboard overview. No new sales maths: every money figure comes from summarize() and the
// existing fact rules; these only pick periods, compare them, bucket days and group already-counted rows.

export const PERIODS = ["today", "last_7_days", "last_30_days", "this_month", "last_month", "custom"] as const
export type Period = (typeof PERIODS)[number]

export type DayRange = { from: string; to: string }

/** The inclusive Los Angeles day range of a period, given today's LA day (YYYY-MM-DD). Custom uses from/to as given. */
export function periodRange(period: Period, today: string, custom?: Partial<DayRange>): DayRange {
  switch (period) {
    case "today":
      return { from: today, to: today }
    case "last_7_days":
      return { from: shiftDay(today, -6), to: today }
    case "this_month":
      return { from: `${today.slice(0, 7)}-01`, to: today }
    case "last_month": {
      const firstThis = `${today.slice(0, 7)}-01`
      const lastPrev = shiftDay(firstThis, -1)
      return { from: `${lastPrev.slice(0, 7)}-01`, to: lastPrev }
    }
    case "custom":
      return { from: custom?.from ?? shiftDay(today, -29), to: custom?.to ?? today }
    case "last_30_days":
    default:
      return { from: shiftDay(today, -29), to: today }
  }
}

/** The range of the same length immediately before `range` (a 30-day range compares with the 30 days before it). */
export function previousRange(range: DayRange): DayRange {
  const length = daysBetween(range.from, range.to).length
  const to = shiftDay(range.from, -1)
  return { from: shiftDay(to, -(length - 1)), to }
}

export type Change = { current: number; previous: number; delta: number; percent: number | null }

/** current vs previous; percent is null when the previous value is zero (no fabricated "infinite" growth). One decimal. */
export function compare(current: number, previous: number): Change {
  const delta = current - previous
  const percent = previous !== 0 ? Math.round((delta * 1000) / Math.abs(previous)) / 10 : null
  return { current, previous, delta, percent }
}

/**
 * A comparison only when the previous period's figure is itself complete (e.g. net profit, which is unknown, not zero,
 * while any previous order's cost is missing). Otherwise no previous number at all, and the reason.
 */
export function compareWhenComplete(current: number, previous: number, previousComplete: boolean): { change: Change | null; omitted: "previous_cost_incomplete" | null } {
  return previousComplete ? { change: compare(current, previous), omitted: null } : { change: null, omitted: "previous_cost_incomplete" }
}

export type SeriesPoint = { key: string; label: string; from: string; to: string; orders: number; revenue_cents: number }

/** Daily up to `weeklyAfter` days, then Monday-start weeks (each week clipped to the range). Sums the summary's day rows. */
export function bucketDays(days: readonly Pick<DayRow, "day" | "orders" | "revenue_cents">[], weeklyAfter = 45): { granularity: "day" | "week"; points: SeriesPoint[] } {
  if (days.length <= weeklyAfter) {
    return { granularity: "day", points: days.map((d) => ({ key: d.day, label: d.day, from: d.day, to: d.day, orders: d.orders, revenue_cents: d.revenue_cents })) }
  }
  const points: SeriesPoint[] = []
  for (const d of days) {
    const week = mondayOf(d.day)
    let p = points[points.length - 1]
    if (!p || p.key !== week) {
      p = { key: week, label: `Week of ${week}`, from: d.day, to: d.day, orders: 0, revenue_cents: 0 }
      points.push(p)
    }
    p.to = d.day
    p.orders += d.orders
    p.revenue_cents += d.revenue_cents
  }
  return { granularity: "week", points }
}

export function mondayOf(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay() // 0 = Sunday
  return shiftDay(day, -((weekday + 6) % 7))
}

const LA_PARTS = new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TZ, weekday: "short", hour: "numeric", hourCycle: "h23" })
const WEEKDAY_INDEX: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }

/** Weekday (0 = Monday) and hour (0-23) of an ISO time on the Los Angeles clock. */
export function laWeekdayHour(iso: string): { weekday: number; hour: number } {
  const parts = LA_PARTS.formatToParts(new Date(iso))
  const weekday = WEEKDAY_INDEX[parts.find((p) => p.type === "weekday")?.value ?? "Mon"] ?? 0
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24
  return { weekday, hour }
}

/** Counted orders by placement weekday x hour (LA). grid[weekday][hour]; totals per weekday and per hour. */
export function orderHeat(orders: readonly Pick<OrderFact, "placed_at">[]): { grid: number[][]; by_weekday: number[]; by_hour: number[]; max: number } {
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0))
  for (const o of orders) {
    const { weekday, hour } = laWeekdayHour(o.placed_at)
    grid[weekday][hour]++
  }
  const by_weekday = grid.map((row) => row.reduce((s, n) => s + n, 0))
  const by_hour = Array.from({ length: 24 }, (_, h) => grid.reduce((s, row) => s + row[h], 0))
  const max = Math.max(0, ...grid.flat())
  return { grid, by_weekday, by_hour, max }
}

export type Dimensions = Map<string, { brand: string | null; category: string | null }>

/** Brand slugs replaced by the catalog's display name (category metadata), else a tidied slug. Returns a new map. */
export function nameBrands(dims: Dimensions, names: Record<string, string>): Dimensions {
  return new Map([...dims].map(([id, d]) => [id, { ...d, brand: d.brand ? names[d.brand] ?? prettifySlug(d.brand) : null }]))
}

export type RevenueGroup = { key: string; title: string; units: number; revenue_cents: number; share: number }

/** Top-line rows (product level, line price x quantity) grouped by brand or category. Unknown values group as "None". */
export function groupTopRows(rows: readonly TopRow[], dims: Dimensions, by: "brand" | "category", limit = 8): RevenueGroup[] {
  const total = rows.reduce((s, r) => s + r.revenue_cents, 0)
  const groups = new Map<string, RevenueGroup>()
  for (const r of rows) {
    const value = dims.get(r.key)?.[by] ?? null
    const key = value ?? "none"
    const g = groups.get(key) ?? { key, title: value ?? (by === "brand" ? "No brand" : "No category"), units: 0, revenue_cents: 0, share: 0 }
    g.units += r.units
    g.revenue_cents += r.revenue_cents
    groups.set(key, g)
  }
  return [...groups.values()]
    .map((g) => ({ ...g, share: total > 0 ? g.revenue_cents / total : 0 }))
    .sort((a, b) => b.revenue_cents - a.revenue_cents || b.units - a.units || a.title.localeCompare(b.title))
    .slice(0, limit)
}

export type LargeOrder = { id: string; number: string; day: string; total_cents: number; revenue_cents: number; method: OrderFact["method"]; legacy: boolean }

/** The biggest counted orders of the range by original total (order number only; never a name or email). */
export function largeOrders(orders: readonly OrderFact[], limit = 5): LargeOrder[] {
  return [...orders]
    .sort((a, b) => b.total_cents - a.total_cents || b.placed_at.localeCompare(a.placed_at))
    .slice(0, limit)
    .map((o) => ({ id: o.id, number: o.number, day: o.day, total_cents: o.total_cents, revenue_cents: o.total_cents - o.refunded_cents, method: o.method, legacy: o.legacy }))
}

export type SplitRow = { key: string; label: string; orders: number; revenue_cents: number; share: number }

/**
 * Orders and revenue per label (e.g. shipping method name) over summarize()'s own per-order revenue (revenueMovements),
 * so the rows sum to the Sales report on either basis. On cash basis a refund-only order adds its (negative) refund to
 * its label without counting as an order. An order with no label is "Not recorded". Share = share of booked orders.
 */
export function splitBy(moves: readonly RevenueMovement[], labelOf: Map<string, string>): SplitRow[] {
  const total = moves.filter((m) => m.booked).length
  const groups = new Map<string, SplitRow>()
  for (const m of moves) {
    const label = labelOf.get(m.fact.id) ?? "Not recorded"
    const g = groups.get(label) ?? { key: label, label, orders: 0, revenue_cents: 0, share: 0 }
    if (m.booked) g.orders++
    g.revenue_cents += m.revenue_cents
    groups.set(label, g)
  }
  return [...groups.values()].map((g) => ({ ...g, share: total > 0 ? g.orders / total : 0 })).sort((a, b) => b.orders - a.orders || b.revenue_cents - a.revenue_cents || a.label.localeCompare(b.label))
}

export type StockFlag = { product_id: string; title: string; revenue_cents: number; units: number; state: string; available: number; unit: string }

/** Best sellers (by revenue, in order) whose stock item is out, low or has no level. One row per product (its scarcest item). */
export function bestSellersLowStock(
  top: readonly TopRow[],
  stock: readonly { product_id: string | null; state: string; available: number; unit: string }[],
  limit = 6
): StockFlag[] {
  const worst = new Map<string, { state: string; available: number; unit: string }>()
  const rank: Record<string, number> = { out: 0, no_stock_level: 1, low: 2 }
  for (const s of stock) {
    if (!s.product_id || !(s.state in rank)) continue
    const prev = worst.get(s.product_id)
    if (!prev || rank[s.state] < rank[prev.state] || (rank[s.state] === rank[prev.state] && s.available < prev.available)) worst.set(s.product_id, s)
  }
  return top
    .filter((t) => worst.has(t.key))
    .slice(0, limit)
    .map((t) => ({ product_id: t.key, title: t.title, revenue_cents: t.revenue_cents, units: t.units, ...worst.get(t.key)! }))
}

/** Visitors -> buyers conversion; null when no visitor was counted (tracking off or no data). */
export function conversion(visitors: number, buyers: number): number | null {
  return visitors > 0 ? Math.round((buyers * 1000) / visitors) / 10 : null
}
