import type { funnelRows, summarizeMoney } from "./metrics"
import type { Bin } from "./heatmap"

export type Overview = {
  totals: {
    visitors: number
    sessions: number
    buyers: number
    purchases: number
    new_visitors: number
    returning_visitors: number
    zero_searches: number
    conversion_rate: number | null
  }
  money: ReturnType<typeof summarizeMoney>
  funnel: ReturnType<typeof funnelRows>
  daily: { day: string; visitors: number; sessions: number; purchases: number }[]
  breakdowns: { dimension: string; label: string; sessions: number; visitors: number; purchases: number }[]
  products: { product_id: string; title: string | null; views: number; added: number; bought: number }[]
  search_terms: { term: string; zero_results: number }[]
  network: { vpn_known: number; proxy_known: number; known: number; vpn: number; proxy: number; visitors: number }
}
export type AnalyticsReport = {
  range: { from: string; to: string; compare_from: string | null; compare_to: string | null; timezone: string }
  tracking_enabled: boolean
  retention_days: number
  overview?: Overview
  previous?: Overview
  map?: {
    bins: Bin[]
    sources?: { device: number | null; ip: number | null }
    cell_degrees: number
    minimum: number
    currency: string
    weight: string
  }
  explorer?: {
    rows: { event: string; params: Record<string, unknown>; events: number; visitors: number }[]
    has_more: boolean
    offset: number
  }
}
