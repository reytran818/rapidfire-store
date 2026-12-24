// Tunables for restock forecasting. Staff edit the ForecastSettings in the
// admin ("Buying" page, settings drawer); everything else is a fixed rule that
// is documented in CLAUDE.md ("Restock forecasting").

export type BrandSettings = {
  /** Days from placing an order with this brand's supplier to stock on the shelf. */
  lead_time_days?: number
  /** Supplier case / pack size: suggested quantities are rounded UP to a multiple of it. */
  pack_size?: number
  /** Legacy quantities are converted per item, never silently treated as grams. */
  pack_size_unit?: "legacy_pool_units" | "g" | "units"
  /** Free-text supplier name for the buying list (defaults to the brand). */
  supplier?: string
}

export type ForecastSettings = {
  /** Half-life of the exponentially weighted moving average, in days. */
  half_life_days: number
  /** Order-up-to target: days of stock the order should leave after it arrives. */
  target_coverage_days: number
  /** Probability of not stocking out during the lead time (0.5 to 0.999). */
  service_level: number
  /** Lead time for brands without their own setting. */
  default_lead_time_days: number
  /** How often staff buy (the weekly brief): an item is flagged when it would cross its reorder point before the next review. */
  review_period_days: number
  /** Used when a product has no `metadata.low_stock_threshold`. In inventory units (pool units for shared pools). */
  default_low_stock_threshold: number
  /** Per brand slug (strain_profile.brands[0]). */
  brands: Record<string, BrandSettings>
}

export const DEFAULT_SETTINGS: ForecastSettings = {
  half_life_days: 28,
  target_coverage_days: 21,
  service_level: 0.95,
  default_lead_time_days: 7,
  review_period_days: 7,
  default_low_stock_threshold: 5,
  brands: {},
}

export const SETTINGS_LIMITS = {
  half_life_days: [3, 365],
  target_coverage_days: [1, 180],
  service_level: [0.5, 0.999],
  default_lead_time_days: [0, 120],
  review_period_days: [1, 60],
  default_low_stock_threshold: [0, 10_000],
  lead_time_days: [0, 120],
  pack_size: [0.5, 10_000],
} as const

/** Days of history the velocity looks at (bounded by when the store's history starts). */
export const HISTORY_WINDOW_DAYS = 180
/** Recent vs prior window for rising / falling. */
export const TREND_WINDOW_DAYS = 28
/** A trend needs at least this many units in the window that defines it. */
export const TREND_MIN_UNITS = 3
/** rising: recent rate >= prior x 1.5; falling: recent rate <= prior x 0.5. */
export const TREND_RISE_RATIO = 1.5
export const TREND_FALL_RATIO = 0.5
/** Slow mover: more than this many days of cover. */
export const SLOW_MOVER_COVER_DAYS = 60
/** Dead stock: in stock and no sale for this many days (needs at least that much history). */
export const DEAD_STOCK_DAYS = 45
/** A product created in the new store less than this long ago with no sales is "new". */
export const NEW_PRODUCT_DAYS = 30
/** New products borrow this share of their category's average rate (conservative). */
export const CATEGORY_FALLBACK_SHARE = 0.5
/** Abandoned cart: not completed and untouched for this long... */
export const ABANDONED_CART_MIN_AGE_HOURS = 24
/** ...and touched within this many days (older carts are noise). */
export const ABANDONED_CART_WINDOW_DAYS = 30
/** Day-of-week factors only once the store has this much history and volume. */
export const DOW_MIN_DAYS = 56
export const DOW_MIN_UNITS = 280
/** Confidence thresholds (distinct paid orders, in-stock days observed, units). */
export const CONFIDENCE_RULES = {
  high: { orders: 12, in_stock_days: 56, units: 20 },
  medium: { orders: 4, in_stock_days: 28, units: 4 },
} as const
/** A search with this many hits or fewer is a "low result" demand signal. */
export const LOW_RESULT_HITS = 2
/** Weekly series shown in the admin per item. */
export const SERIES_WEEKS = 26
/** Forecast runs whose item rows are kept (older runs keep only their summary). */
export const KEEP_ITEM_RUNS = 3
/** Daily stock observations kept per item. */
export const KEEP_STOCK_DAYS = 400
/** Business time zone: days, weekdays and the weekly brief follow it. */
export const BUSINESS_TZ = "America/Los_Angeles"
/** The warehouse whose stock is forecast. */
export const WAREHOUSE_NAME = "Rapidfire Warehouse"

/**
 * Search text reaches staff email and the AI only when it was typed from at
 * least this many different sources (hashed IP or session): one person's
 * typed name, address or injected instructions never gets through alone.
 */
export const MIN_SEARCH_SOURCES = 2
/** Short keyed hashes kept per (day, query) row; enough to tell 2+ sources apart. */
export const MAX_SEARCH_SOURCE_HASHES = 8
