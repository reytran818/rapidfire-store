// Data access for the backend's smart search (GET /store/smart-search and
// GET /store/smart-search/suggest). Plain fetch, no "use server": it works in
// client components (type-ahead straight to the API, cancellable with an
// AbortSignal) and in server components alike.
//
// Never cache these responses at the edge or in the Next data cache: they carry
// stock and price.

import { getRuntimeBackendUrl } from "@lib/util/backend-url"

export type SmartSearchMode = "instant" | "smart" | "auto"

export type SmartSearchSort =
  | "relevance"
  | "popular"
  | "price_asc"
  | "price_desc"
  | "newest"
  | "potency"

/** A lightweight search result. Open the product page by `handle`. */
export type SmartSearchHit = {
  id: string
  handle: string
  title: string
  thumbnail: string | null
  brand: string | null
  /** indica | sativa | hybrid | cbd, or null when unknown. */
  strain_type: string | null
  /** Lowest variant price in USD (major units), null when unpriced. */
  price_from: number | null
  /** Highest price among the same matching sizes. */
  price_to: number | null
  in_stock: boolean
}

/** The filters the search applied (rule parser and/or model). Every value exists in the live catalog. */
export type SmartSearchFilters = {
  /** Category handles: flower, vapes, edibles ... */
  categories: string[]
  subcategories: string[]
  strain_types: string[]
  /** Brand slugs. */
  brands: string[]
  tiers: string[]
  product_types: string[]
  /** Size keys in grams: "3.5g", "7g", "14g", "28g" ... */
  feelings: string[]
  sizes: string[]
  price_min: number | null
  price_max: number | null
  in_stock: boolean
  sort: SmartSearchSort
  similar_to: { id: string; handle: string; title: string } | null
  /** Free-text remainder that was searched. */
  text: string
}

export type SmartSearchResponse = {
  hits: SmartSearchHit[]
  filters: SmartSearchFilters
  /** One line for the UI ("Showing indica flower under $40"); null for plain name searches. */
  explanation: string | null
  /** "smart" when filters were applied, "instant" for a plain text search. */
  mode_used: "instant" | "smart"
  /** Server time in milliseconds. */
  took_ms: number
  /** Matches before the limit. */
  total: number
  /** Who read the query: nothing, the rules, the model, or a cached model parse. */
  parser: "none" | "rules" | "ai" | "ai_cache"
  /** Filters dropped to avoid an empty page, e.g. ["price"]. The explanation says so. */
  relaxed: string[]
  /** Unsupported effect or health words that were not used as filters. */
  unmapped: string[]
}

export type SmartSuggestResponse = {
  products: Array<{
    id: string
    handle: string
    title: string
    thumbnail: string | null
    brand: string | null
  }>
  brands: Array<{ slug: string; name: string }>
  categories: Array<{ handle: string; name: string }>
  took_ms: number
}

export class SmartSearchError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Seconds to wait before retrying, when the API rate limited the request. */
    readonly retryAfter?: number
  ) {
    super(message)
    this.name = "SmartSearchError"
  }
}

async function get<T>(
  path: string,
  params: Record<string, string>,
  signal?: AbortSignal,
  forwardedFor?: string
): Promise<T> {
  const url = new URL(path, getRuntimeBackendUrl())
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value)
  }
  const response = await fetch(url, {
    method: "GET",
    signal,
    cache: "no-store",
    headers: {
      "x-publishable-api-key": process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ?? "",
      accept: "application/json",
      // Only set on calls made from the Next server (see smart-search-server.ts).
      ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}),
    },
  })
  if (!response.ok) {
    const retryAfter = Number.parseInt(response.headers.get("retry-after") ?? "", 10)
    throw new SmartSearchError(
      response.status === 429 ? "Too many searches, try again in a moment" : `Search failed (${response.status})`,
      response.status,
      Number.isFinite(retryAfter) ? retryAfter : undefined
    )
  }
  return (await response.json()) as T
}

/**
 * Search the catalog. `mode: "auto"` (default) answers names instantly and reads
 * intent ("indica under $40", "gummies", "eighth of flower") into filters.
 * Pass `signal` to cancel a request when the shopper keeps typing.
 */
export async function smartSearch(
  q: string,
  options: {
    limit?: number
    offset?: number
    mode?: SmartSearchMode
    signal?: AbortSignal
    /** Shopper IP to forward as `x-forwarded-for`. Only for calls made from the Next server. */
    forwardedFor?: string
  } = {}
): Promise<SmartSearchResponse> {
  const query = q.trim()
  const params: Record<string, string> = { q: query, mode: options.mode ?? "auto" }
  if (options.limit) {
    params.limit = String(options.limit)
  }
  if (options.offset !== undefined) params.offset = String(options.offset)
  return get<SmartSearchResponse>("/store/smart-search", params, options.signal, options.forwardedFor)
}

/** Type-ahead suggestions (products, brands, categories). Empty input returns nothing without a request. */
export async function smartSuggest(
  q: string,
  options: { signal?: AbortSignal; forwardedFor?: string } = {}
): Promise<SmartSuggestResponse> {
  const query = q.trim()
  if (query.length === 0) {
    return { products: [], brands: [], categories: [], took_ms: 0 }
  }
  return get<SmartSuggestResponse>("/store/smart-search/suggest", { q: query }, options.signal, options.forwardedFor)
}
