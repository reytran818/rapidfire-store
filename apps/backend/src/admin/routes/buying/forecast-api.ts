// Admin-side client for /admin/forecasting (plain fetch, session cookie auth).
// Types mirror src/lib/forecasting/types.ts (the admin bundle does not import
// backend code).

export type Confidence = "low" | "medium" | "high"

export type WeekPoint = { week_start: string; units: number; days?: number; in_stock_days: number }

export type ForecastItem = {
  inventory_item_id: string
  sku: string | null
  item_title: string
  product_id: string
  product_title: string
  product_handle: string
  product_ids: string[]
  brand: string | null
  brand_slug: string | null
  supplier: string
  category_id: string | null
  category_name: string | null
  is_pool: boolean
  quantity_compatibility?: string
  unit_label: string
  removed_quantity?: number
  stocked: number
  reserved: number
  available: number
  incoming: number
  position: number
  units_sold: number
  paid_orders: number
  last_sale_day: string | null
  days_since_last_sale: number | null
  history_days: number
  in_stock_days: number
  out_of_stock_days: number
  daily_rate: number | null
  weekly_rate: number | null
  rate_source: "history" | "category_average" | "none"
  days_of_cover: number | null
  lead_time_days: number
  pack_size: number | null
  suggested_qty: number
  needs_reorder: boolean
  trend: string
  abandoned_cart_units: number
  confidence: Confidence
  confidence_note: string
  flags: string[]
  retail_value: number | null
  reason: string
  reasoning: string[]
  weekly_series: WeekPoint[]
}

export type ForecastSummary = {
  quantity_totals?: { suggested: Record<string, number>; abandoned: Record<string, number>; sold?: Record<string, number> }
  built_at: string
  items: number
  needs_reorder: number
  stockout_risk_7d: number
  low_cover: number
  slow_movers: number
  dead_stock: number
  dead_never_sold?: number
  items_with_sales?: number
  rising: number
  falling: number
  new_products: number
  out_of_stock_with_demand: number
  slow_mover_value: number
  dead_stock_value: number
  suggested_units: number | null
  confidence: Record<Confidence, number>
  reorder_confidence: Record<Confidence, number>
  lost_demand: {
    stockout_items: number
    stockout_days_30d: number
    abandoned_carts: number
    abandoned_cart_units: number | null
    zero_result_searches: number
    low_result_searches: number
    /** Live back-in-stock requests, added by GET /admin/forecasting (not part of the nightly run). */
    waiting_requests?: number
    top_searches: { query: string; searches: number; zero_result: number; sources?: number }[]
  }
  history: { start_day: string | null; days: number; paid_orders: number; units: number | null; day_of_week_active: boolean }
}

export type BrandSettings = { lead_time_days?: number; pack_size?: number; pack_size_unit?: "legacy_pool_units" | "g" | "units"; supplier?: string }

export type ForecastSettings = {
  half_life_days: number
  target_coverage_days: number
  service_level: number
  default_lead_time_days: number
  review_period_days: number
  default_low_stock_threshold: number
  brands: Record<string, BrandSettings>
}

export type RunInfo = { id: string; built_at: string; trigger: string; item_count: number; duration_ms: number }

export type ListResponse = {
  /** Shoppers waiting for a back-in-stock email (counts only); null when it could not be read. */
  waiting?: { total: number | null; by_product: Record<string, number> } | null
  run: RunInfo
  summary: ForecastSummary
  settings: ForecastSettings
  items: ForecastItem[]
  count: number
  offset: number
  limit: number
  views: Record<string, number>
  facets: {
    brands: { slug: string; name: string; count: number }[]
    categories: { id: string; name: string; count: number }[]
  }
}

export type Brief = {
  id: string
  week_key: string
  built_at: string
  source: "ai" | "deterministic"
  text: string
  deterministic_text: string
  ai: { status: string; model?: string; unknown_numbers?: string[] } | null
  email: { sent: number; skipped: number; failed: number; recipients: number; at: string } | null
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "include",
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
  })
  const body = (await response.json().catch(() => null)) as (T & { message?: string }) | null
  if (!response.ok) throw new Error(body?.message ?? `Request failed (${response.status})`)
  return body as T
}

export type ListParams = {
  view: string
  brand?: string
  category?: string
  confidence?: string
  q?: string
  sort: string
  order?: "asc" | "desc"
  offset: number
  limit: number
}

export const listForecast = (params: ListParams) => {
  const search = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") search.set(k, String(v))
  }
  return request<ListResponse>(`/admin/forecasting?${search.toString()}`)
}

export const getProductForecast = (productId: string) =>
  request<{ run: RunInfo; items: ForecastItem[]; totals: { quantities: Record<"available" | "suggested_qty" | "units_sold", Record<string, number>>; available: number | null; suggested_qty: number | null; units_sold: number | null; needs_reorder: number } }>(
    `/admin/forecasting/products/${encodeURIComponent(productId)}`
  )

export const rebuildForecast = () => request<{ run: RunInfo }>("/admin/forecasting/run", { method: "POST", body: "{}" })

export const getSettings = () =>
  request<{ settings: ForecastSettings; defaults: ForecastSettings }>("/admin/forecasting/settings")

export const saveSettings = (patch: Partial<ForecastSettings> & { brands?: Record<string, BrandSettings | null> }) =>
  request<{ settings: ForecastSettings }>("/admin/forecasting/settings", { method: "POST", body: JSON.stringify(patch) })

export const getBrief = () => request<{ brief: Brief | null }>("/admin/forecasting/brief")

export const writeBrief = (send: boolean) =>
  request<{ brief: Brief }>("/admin/forecasting/brief", { method: "POST", body: JSON.stringify({ send }) })

/** Downloads the buying list CSV with the quantities staff edited. */
export async function downloadBuyingList(quantities: Record<string, number>) {
  const response = await fetch("/admin/forecasting/buying-list.csv", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "text/csv" },
    body: JSON.stringify({ quantities }),
  })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    throw new Error(body?.message ?? `Export failed (${response.status})`)
  }
  const blob = await response.blob()
  const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? "buying-list.csv"
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export const formatMoney = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`

export const formatWeekly = (weekly: number | null) => {
  if (weekly === null) return "-"
  if (weekly <= 0) return "0"
  return weekly < 10 ? `~${Math.round(weekly * 10) / 10}` : `~${Math.round(weekly)}`
}

export const formatCover = (days: number | null) => {
  if (days === null) return "-"
  if (days >= 365) return "365+"
  if (days < 1) return "<1"
  return String(Math.floor(days))
}

export const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })

export const CONFIDENCE_COLOR: Record<Confidence, "green" | "blue" | "orange"> = {
  high: "green",
  medium: "blue",
  low: "orange",
}
