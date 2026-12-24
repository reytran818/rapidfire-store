// Tunables for the recommendation engine. Everything here is deterministic
// arithmetic: no randomness, no external service.

/** An item pair counts as co-purchased only with at least this many distinct paid orders... */
export const MIN_PAIR_ORDERS = 2
/** ...bought by at least this many distinct customers (one customer's repeat orders are not a pattern). */
export const MIN_PAIR_CUSTOMERS = 2
/** Paired products kept per source product in the snapshot. */
export const MAX_PAIRS_PER_PRODUCT = 24
/** Orders with more distinct products than this are skipped for pairing (bulk or reseller orders). */
export const MAX_PRODUCTS_PER_PAIRING_ORDER = 30
/** Oldest order (in days) that still feeds co-occurrence and popularity. */
export const ORDER_WINDOW_DAYS = 730
/** Hard cap on orders read by one snapshot build. */
export const MAX_ORDERS_PER_BUILD = 20000

export const DEFAULT_LIMIT = 12
export const MAX_LIMIT = 24
export const ALSO_BOUGHT_DEFAULT_LIMIT = 8
export const MAX_VIEWED_IDS = 24
export const MAX_CUSTOMER_ORDERS = 60

/** Memory copy of the snapshot is re-checked against the stored one this often. */
export const SNAPSHOT_REVALIDATE_MS = 60_000
/** A snapshot older than this is rebuilt on demand (the job normally refreshes it every 30 minutes). */
export const SNAPSHOT_MAX_AGE_MS = 3 * 60 * 60 * 1000
/** Next owns the tagged rail cache. Intermediaries must not serve old source prices after a purge. */
export const PUBLIC_CACHE_CONTROL = "no-store"
export const PRIVATE_CACHE_CONTROL = "private, no-store"

// Buy again ranking: score = orders + RECENCY_WEIGHT * 0.5^(days / RECENCY_HALF_LIFE_DAYS)
export const BUY_AGAIN_RECENCY_WEIGHT = 2
export const BUY_AGAIN_HALF_LIFE_DAYS = 60

// For you weights (sum of the five affinity weights is 1; popularity is a small tie-breaker).
export const FOR_YOU_WEIGHTS = {
  category: 0.34,
  brand: 0.22,
  strain: 0.14,
  tier: 0.1,
  price: 0.2,
  popularity: 0.08,
  featured: 0.02,
}
export const FOR_YOU_PURCHASE_WEIGHT = 3
export const FOR_YOU_PURCHASE_HALF_LIFE_DAYS = 90
export const FOR_YOU_VIEW_WEIGHT = 1
export const FOR_YOU_VIEW_POSITION_DECAY = 0.9
/** Variety penalties applied per already picked item in the same category / brand. */
export const FOR_YOU_CATEGORY_PENALTY = 0.12
export const FOR_YOU_BRAND_PENALTY = 0.1
