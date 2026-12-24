// Admin client and formatting for the Dashboard overview (GET /admin/reports/overview). Types mirror the backend; the
// admin bundle does not import backend code. Profit fields exist only when the server sent them (costs.view).
import { qs, request, type Summary } from "./inventory-api"

export const PERIOD_OPTIONS = [
  { key: "today", label: "Today" },
  { key: "last_7_days", label: "7 days" },
  { key: "last_30_days", label: "30 days" },
  { key: "this_month", label: "This month" },
  { key: "last_month", label: "Last month" },
  { key: "custom", label: "Custom" },
] as const
export type PeriodKey = (typeof PERIOD_OPTIONS)[number]["key"]

export type Change = { current: number; previous: number; delta: number; percent: number | null }
export type SeriesPoint = { key: string; label: string; from: string; to: string; orders: number; revenue_cents: number }
export type RevenueGroup = { key: string; title: string; units: number; revenue_cents: number; share?: number }
export type ProfitGroup = {
  key: string
  title: string
  units: number
  revenue_cents: number
  known_revenue_cents: number
  cogs_cents: number
  profit_cents: number
  margin_percent: number | null
  unknown_units: number
  unknown_revenue_cents: number
}

export type Overview = {
  as_of: string
  timezone: string
  period: PeriodKey
  range: { from: string; to: string }
  previous_range: { from: string; to: string }
  options: Summary["options"]
  kpis: Record<"revenue" | "orders" | "aov" | "units" | "refunds" | "new_customers" | "returning_customers", Change>
  summary: Summary
  series: { granularity: "day" | "week"; points: SeriesPoint[] }
  heat: { grid: number[][]; by_weekday: number[]; by_hour: number[]; max: number }
  top_products: RevenueGroup[]
  top_brands: RevenueGroup[]
  top_categories: RevenueGroup[]
  methods: Summary["methods"]
  delivery: Array<{ key: string; label: string; orders: number; revenue_cents: number; share: number }>
  conversion: { visitors: number; buyers: number; percent: number | null; previous_percent: number | null }
  large_orders: Array<{ id: string; number: string; day: string; total_cents: number; revenue_cents: number; method: string; legacy: boolean }>
  low_stock: { out: number; low: number; ok: number; no_stock_level: number; default_threshold: number }
  best_sellers_low_stock: Array<{ product_id: string; title: string; revenue_cents: number; units: number; state: string; available: number; unit: string }>
  profit?: ProfitView
}

export type ProfitView =
  | { available: false; reason: "placed_basis_only" }
  | {
      available: true
      gross_profit_cents: number
      /** null when the previous period's cost is incomplete (its gross profit covers fewer sales, so no comparison). */
      gross_profit: Change | null
      gross_comparison_omitted: "previous_cost_incomplete" | null
      gross_margin_percent: number | null
      previous_gross_margin_percent: number | null
      costed: { orders: number; sales_cents: number }
      uncosted: { orders: number; sales_cents: number; imported_orders: number }
      cogs_cents: number
      delivery: { cost_cents: number; unknown_orders: number; shipping_charged_cents: number; difference_cents: number }
      complete: boolean
      incomplete: string[]
      incomplete_products: number
      net:
        | {
            visible: true
            running_cents: number
            net_profit_cents: number
            /** null when the previous period's cost is incomplete (its net profit is unknown, so no comparison). */
            net_profit: Change | null
            comparison_omitted: "previous_cost_incomplete" | null
            net_margin_percent: number | null
          }
        | { visible: false; reason: "cost_incomplete" | "needs_pay_view" }
      series: Array<{ day: string; costed_sales_cents: number; gross_profit_cents: number; uncosted_orders: number }>
      top_products: ProfitGroup[]
      top_brands: ProfitGroup[]
      top_categories: ProfitGroup[]
      /** Groups with no known-cost sales: kept out of the profit rankings (their profit is unknown, not $0). */
      cost_unknown: { products: ProfitGroup[]; brands: ProfitGroup[]; categories: ProfitGroup[] }
      margin_by_category: ProfitGroup[]
      lists: { best: ProfitGroup[]; worst: ProfitGroup[]; losing: ProfitGroup[] }
    }

export type OverviewParams = {
  period: PeriodKey
  from?: string
  to?: string
  basis: "placed" | "cash"
  include_legacy: boolean
  exclude_testers: boolean
  fresh?: boolean
}

export const getOverview = (p: OverviewParams) =>
  request<Overview>(
    `/admin/reports/overview${qs({
      period: p.period,
      from: p.period === "custom" ? p.from : undefined,
      to: p.period === "custom" ? p.to : undefined,
      basis: p.basis,
      include_legacy: p.include_legacy,
      exclude_testers: p.exclude_testers,
      fresh: p.fresh ? "1" : undefined,
    })}`
  )

// ---- formatting (pure, unit tested) ------------------------------------------------------------

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })
const usdWhole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })
const count = new Intl.NumberFormat("en-US")

/** $1,234.56 */
export const dollars = (cents: number) => usd.format(cents / 100)
/** $1,235 (whole dollars) for big KPI numbers and axes; exact cents stay in titles and tables. */
export const dollarsWhole = (cents: number) => usdWhole.format(Math.round(cents / 100))
/** $12.3k / $1.2M for chart axes. */
export function dollarsShort(cents: number): string {
  const d = cents / 100
  const abs = Math.abs(d)
  if (abs >= 1_000_000) return `${d < 0 ? "-" : ""}$${(abs / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`
  if (abs >= 1_000) return `${d < 0 ? "-" : ""}$${(abs / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}k`
  return `${d < 0 ? "-" : ""}$${Math.round(abs)}`
}
export const number = (n: number) => count.format(Math.round(n * 10) / 10)
/** 12.3% ; a dash when unknown (never 0% for "no data"). */
export const percent = (p: number | null | undefined) => (p === null || p === undefined ? "–" : `${p.toFixed(1)}%`)

export type Trend = { direction: "up" | "down" | "flat" | "new"; text: string; good: boolean | null }

/**
 * How a KPI moved against the previous period, in words a screen reader reads too. `higherIsBetter` false for refunds.
 * No percent against zero: a figure that was 0 before is "new", and 0 -> 0 is "no change".
 */
export function trendOf(c: Change, higherIsBetter = true): Trend {
  if (c.delta === 0) return { direction: "flat", text: "No change", good: null }
  if (c.percent === null) return { direction: "new", text: c.previous === 0 ? "New this period" : "Changed", good: null }
  const up = c.delta > 0
  return { direction: up ? "up" : "down", text: `${up ? "+" : ""}${c.percent.toFixed(1)}%`, good: up === higherIsBetter }
}

/** "Nov 6 to Dec 5" style label for a range of LA days. */
export function rangeLabel(r: { from: string; to: string }): string {
  const f = (d: string, withYear: boolean) =>
    new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" })
  if (r.from === r.to) return f(r.from, true)
  const sameYear = r.from.slice(0, 4) === r.to.slice(0, 4)
  return `${f(r.from, !sameYear)} to ${f(r.to, true)}`
}

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
export const hourLabel = (h: number) => (h === 0 ? "12am" : h < 12 ? `${h}am` : h === 12 ? "12pm" : `${h - 12}pm`)

/** Axis ticks on a 1, 2, 2.5, 5 x 10^n step, from at most 0 (or below the minimum) to at least the maximum. */
export function niceTicks(maxValue: number, minValue = 0, count = 4): number[] {
  const top = Math.max(1, maxValue)
  const bottom = Math.min(0, minValue)
  const raw = (top - bottom) / count
  const pow = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw
  const ticks: number[] = []
  for (let v = Math.floor(bottom / step) * step; ticks.length < 2 || ticks[ticks.length - 1] < top; v += step) ticks.push(Math.round(v))
  return ticks
}

/**
 * One revenue bar from the zero line to its value, by absolute distance: a positive value rises above y(0), a negative
 * one (a cash-basis day with only refunds) hangs below it. A non-zero value is at least 2px so it stays visible.
 */
export function barRect(value: number, y: (v: number) => number): { y: number; height: number } {
  const zero = y(0)
  if (value === 0) return { y: zero, height: 0 }
  const height = Math.max(2, Math.abs(y(value) - zero))
  return value > 0 ? { y: zero - height, height } : { y: zero, height }
}

/** "N units · 12.3%": the share is the server's (share of ALL groups' revenue), never recomputed from the rows shown. */
export const revenueSub = (g: RevenueGroup) => `${number(g.units)} units${g.share !== undefined ? ` · ${percent(g.share * 100)}` : ""}`
