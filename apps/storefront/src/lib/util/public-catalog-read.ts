/**
 * Which backend reads count as PUBLIC catalog operations: the only reads the render deadline and the bounded
 * transport apply to (lib/config.ts). Default deny: a read qualifies only when it is
 *   - a GET through Next's data cache (shared by every shopper),
 *   - to a path on the allow-list below (catalog, regions, deals list, reviews, public switches),
 *   - sent with no Authorization or Cookie header, and
 *   - not scoped to a cart, customer or order (`cart_id`, `customer_id`, `order_id` in the query).
 * Everything else, including authenticated or cart-specific cached reads (`/store/customers/me`, orders, shipping
 * options of a cart), keeps its previous behaviour: no added time limit, no added signal or dispatcher.
 */

const PUBLIC_CATALOG_PATHS = [
  "/store/products",
  "/store/product-categories",
  "/store/collections",
  "/store/product-tags",
  "/store/product-types",
  "/store/regions",
  "/store/catalog-summary",
  "/store/catalog-cards",
  "/store/deals",
  "/store/reviews",
  "/store/testimonials",
  "/store/payment-providers",
  "/store/affiliates/config",
  "/store/crypto/options",
  "/store/shop-info",
] as const

/** Exact-path entries: their sub-paths are personal (`/store/reviews/eligibility`) or not reads. */
const EXACT_ONLY = new Set<string>(["/store/catalog-cards", "/store/reviews", "/store/payment-providers", "/store/affiliates/config", "/store/crypto/options", "/store/shop-info"])

const PRIVATE_QUERY_KEYS = ["cart_id", "customer_id", "order_id"]
const PRIVATE_HEADERS = ["authorization", "cookie"]

type ReadInit = {
  method?: string
  cache?: string
  headers?: unknown
  query?: Record<string, unknown>
  next?: { revalidate?: number | false; tags?: string[] }
}

/** True when the call goes through Next's data cache, i.e. may be shared across shoppers. */
export function goesThroughDataCache(init?: ReadInit): boolean {
  const next = init?.next
  return init?.cache === "force-cache" || (!!next && (next.revalidate !== undefined || (next.tags?.length ?? 0) > 0))
}

function pathOf(input: unknown): { path: string; params: URLSearchParams } | null {
  try {
    const url = new URL(input instanceof URL ? input.href : String(input), "http://catalog.invalid")
    return { path: url.pathname.replace(/\/+$/, "") || "/", params: url.searchParams }
  } catch {
    return null
  }
}

function headerNames(headers: unknown): string[] {
  if (!headers) return []
  if (typeof (headers as Headers).forEach === "function" && typeof (headers as Headers).get === "function") {
    const names: string[] = []
    ;(headers as Headers).forEach((_v, k) => names.push(k.toLowerCase()))
    return names
  }
  if (Array.isArray(headers)) return headers.map((pair) => String(pair?.[0] ?? "").toLowerCase())
  return Object.entries(headers as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k]) => k.toLowerCase())
}

function onAllowList(path: string): boolean {
  return PUBLIC_CATALOG_PATHS.some((p) => path === p || (!EXACT_ONLY.has(p) && path.startsWith(`${p}/`)))
}

export function isPublicCatalogRead(input: unknown, init?: ReadInit): boolean {
  if (!goesThroughDataCache(init)) return false
  if ((init?.method ?? "GET").toUpperCase() !== "GET") return false
  const parsed = pathOf(input)
  if (!parsed || !onAllowList(parsed.path)) return false
  if (headerNames(init?.headers).some((h) => PRIVATE_HEADERS.includes(h))) return false
  const query = init?.query ?? {}
  if (PRIVATE_QUERY_KEYS.some((k) => parsed.params.has(k) || (query[k] !== undefined && query[k] !== null))) return false
  return true
}
