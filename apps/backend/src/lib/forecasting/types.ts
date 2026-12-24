import type { RawOrder } from "../recommendations/types"
import type { ForecastSettings } from "./config"
import type { Confidence, Trend } from "./engine"

// ---------------------------------------------------------------------------
// Inputs (rows as read from Medusa; tests build them by hand)
// ---------------------------------------------------------------------------

export type CatalogVariant = {
  id: string
  title?: string | null
  sku?: string | null
  manage_inventory?: boolean | null
  metadata?: Record<string, unknown> | null
  calculated_price?: { calculated_amount?: number | null } | null
  inventory_items?: { inventory_item_id: string; required_quantity?: number | null }[] | null
}

export type CatalogProduct = {
  id: string
  title: string
  handle: string
  status?: string | null
  created_at?: string | Date | null
  metadata?: Record<string, unknown> | null
  categories?: { id: string; name?: string | null; handle?: string | null }[] | null
  strain_profile?: { brands?: string[] | null } | null
  variants?: CatalogVariant[] | null
}

export type InventoryRow = {
  metadata?: Record<string, unknown> | null
  id: string
  sku?: string | null
  title?: string | null
  location_levels?:
    | {
        location_id: string
        stocked_quantity?: number | null
        reserved_quantity?: number | null
        incoming_quantity?: number | null
      }[]
    | null
}

export type CartRow = {
  id: string
  updated_at?: string | Date | null
  completed_at?: string | Date | null
  items?: { variant_id?: string | null; quantity?: number | null }[] | null
}

export type StockObservation = { inventory_item_id: string; day: string; available: number }

export type SearchDemandRow = {
  query: string
  day: string
  searches: number
  zero_result: number
  low_result: number
  /** Short keyed hashes of the searching IPs or sessions (never the raw value). */
  sources?: string[]
}

export type BuildForecastInput = {
  now: number
  settings: ForecastSettings
  products: CatalogProduct[]
  inventory: InventoryRow[]
  /** Rapidfire Warehouse; null = sum every location. */
  locationId: string | null
  removals?: Array<{ inventory_item_id: string; quantity: number; created_at?: string | Date }>
  orders: RawOrder[]
  carts: CartRow[]
  stockHistory: StockObservation[]
  searchDemand: SearchDemandRow[]
  /** Brand slug to display name. */
  brandNames: Record<string, string>
}

// ---------------------------------------------------------------------------
// Outputs (stored per run in the forecasting module, served by the admin API)
// ---------------------------------------------------------------------------

export type ForecastFlag =
  | "needs_reorder"
  | "stockout_risk"
  | "low_cover"
  | "slow_mover"
  | "dead_stock"
  | "rising"
  | "falling"
  | "new"
  | "out_of_stock"
  | "lost_demand"

/** `days` = days of the week inside the window (the current and first weeks can be partial). */
export type WeekPoint = { week_start: string; units: number; days: number; in_stock_days: number }

export type ForecastItem = {
  inventory_item_id: string
  sku: string | null
  item_title: string
  product_id: string
  product_title: string
  product_handle: string
  /** Every published product that draws on this item (usually one). */
  product_ids: string[]
  brand: string | null
  brand_slug: string | null
  supplier: string
  category_id: string | null
  category_name: string | null
  /** Shared pool (inventory kit): units are pool units, each size uses size / smallest of them. */
  is_pool: boolean
  quantity_compatibility?: string
  unit_label: string
  removed_quantity?: number

  stocked: number
  reserved: number
  available: number
  incoming: number
  /** available + incoming */
  position: number

  units_sold: number
  paid_orders: number
  last_sale_day: string | null
  days_since_last_sale: number | null
  history_days: number
  in_stock_days: number
  out_of_stock_days: number
  /** Out-of-stock days among the last 30 days of the window. */
  out_of_stock_days_30d: number
  /** Whether part of the out-of-stock time is inferred (no recorded stock for those days). */
  stockout_inferred: boolean

  daily_rate: number | null
  weekly_rate: number | null
  rate_source: "history" | "category_average" | "none"
  sigma_daily: number
  days_of_cover: number | null

  lead_time_days: number
  lead_time_source: "brand" | "default"
  coverage_days: number
  review_days: number
  service_level: number
  safety_stock: number
  reorder_point: number
  order_up_to: number
  pack_size: number | null
  low_stock_threshold: number
  threshold_source: "product" | "default"
  /** The reorder came from the low-stock threshold fallback (low confidence), not the rate. */
  threshold_triggered: boolean
  suggested_qty: number
  needs_reorder: boolean

  trend: Trend
  recent_units: number
  prior_units: number
  abandoned_cart_units: number

  confidence: Confidence
  confidence_note: string
  flags: ForecastFlag[]

  unit_price: number | null
  retail_value: number | null

  /** One line for the table: "Sells ~9/week · 4 days left · lead time 7 days -> order 24". */
  reason: string
  /** Step-by-step reasoning for the detail view. */
  reasoning: string[]
  weekly_series: WeekPoint[]
}

export type ForecastSummary = {
  quantity_totals?: { suggested: Record<string, number>; abandoned: Record<string, number>; sold?: Record<string, number> }
  built_at: string
  today: string
  items: number
  products: number
  needs_reorder: number
  stockout_risk_7d: number
  low_cover: number
  slow_movers: number
  dead_stock: number
  /** Dead stock that never sold in the whole history (as opposed to stopped selling). */
  dead_never_sold: number
  /** Items with at least one paid sale in the history window. */
  items_with_sales: number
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
    top_searches: { query: string; searches: number; zero_result: number; sources: number }[]
  }
  history: {
    start_day: string | null
    days: number
    paid_orders: number
    units: number | null
    unresolved_lines: number
    day_of_week_active: boolean
  }
  brands: { slug: string | null; name: string; needs_reorder: number; quantities?: Record<string, number>; suggested_units: number | null }[]
}

export type ForecastResult = { summary: ForecastSummary; items: ForecastItem[] }
