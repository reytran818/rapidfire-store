import type { AnalyticsReport, Overview } from "../../../../../lib/visitor-tracking/analytics/types"
export type { AnalyticsReport, Overview }

export type Filters = Record<string, string>
export function analyticsUrl(filters: Filters, csv = false) {
  const params = new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== ""))
  if (csv) params.set("format", "csv")
  return `/admin/visitors/stats/analytics?${params}`
}
export async function getAnalytics(filters: Filters): Promise<AnalyticsReport> {
  const response = await fetch(analyticsUrl(filters), { credentials: "include" })
  if (!response.ok)
    throw new Error(
      response.status === 403
        ? "Analytics requires an assigned owner or manager account."
        : "Analytics could not load. Check the filters, try a shorter range, or retry."
    )
  return response.json()
}
export const formatNumber = (n: number | null | undefined) =>
  n == null ? "Not available" : n.toLocaleString(undefined, { maximumFractionDigits: 2 })
export const formatRate = (n: number | null | undefined) => (n == null ? "Not available" : `${n.toFixed(1)}%`)
export const formatMoney = (n: number | null | undefined, currency = "USD") =>
  n == null ? "Not available" : `${currency} ${n.toFixed(2)}`
export const changeLabel = (n: number, previous?: number) =>
  previous == null
    ? ""
    : previous === 0
      ? `${formatNumber(previous)} in comparison; change unavailable`
      : `${(((n - previous) / previous) * 100).toFixed(1)}% vs comparison (${formatNumber(previous)})`
