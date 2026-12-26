/**
 * Data access for the personalisation endpoints (backend: /store/recommendations/*)
 * and the recently viewed list.
 *
 * Deliberately NOT a "use server" module and free of server-only imports, so
 * the same file serves server components, server actions AND client
 * components (the recently viewed helpers need the browser's localStorage).
 * Consequences for callers:
 *  - Endpoints that need the signed-in customer take `authHeaders`, the value
 *    of `getAuthHeaders()` from ./cookies. Call that on the server and pass it in:
 *      const authHeaders = await getAuthHeaders()
 *      const buyAgain = await getBuyAgain(authHeaders)
 *  - Public endpoints (`getAlsoBought`) and the anonymous calls work anywhere, but a server page render must not
 *    use them: the product page rail reads through ./also-bought-server, which is bounded by the render deadline.
 *  - Every function resolves (never throws) with an empty result on failure,
 *    except `reorder`, which returns `{ ok: false, message }`, so a rail simply
 *    stays hidden when the backend is slow or down.
 *
 * Caching: also-bought is identical for everyone. The backend sends no-store;
 * Next keeps it for up to 10 minutes under "recommendations", expired by catalog
 * changes. Everything personal is `no-store`.
 *
 * `reorder` changes the customer's cart. After it succeeds the caller (a
 * server action) must `revalidateTag(await getCacheTag("carts"))` and, when
 * `result.cart_created` is true, `await setCartId(result.cart_id)`
 * (both from ./cookies and ./cart), exactly like `addToCart` does.
 */

import { MAX_RECENTLY_VIEWED, isProductId } from "./recently-viewed"
export { RECENTLY_VIEWED_KEY, MAX_RECENTLY_VIEWED, RECENTLY_VIEWED_EVENT, readRecentlyViewed, recordRecentlyViewed, onRecentlyViewedChange } from "./recently-viewed"

import { getRuntimeBackendUrl } from "@lib/util/backend-url"

// ---------------------------------------------------------------------------
// Types

/** The value of getAuthHeaders(): `{ authorization: "Bearer ..." }` or `{}`. */
export type AuthHeaders = { authorization: string } | Record<string, never>

export type StrainType = "indica" | "sativa" | "hybrid" | "cbd"

/** A size of a product with its current price and stock. Money is in major units (dollars). */
export type RecommendationVariant = {
  id: string
  /** Medusa variant title, e.g. "0.125oz". Label it with `sizeLabel({ title, denomination, unit })`. */
  title: string
  denomination: number | null
  unit: string | null
  price: number | null
  currency_code: string
  in_stock: boolean
}

export type RecommendationCard = {
  id: string
  handle: string
  title: string
  thumbnail: string | null
  brand: string | null
  strain_type: StrainType | null
  /** Tier slug ("aaa", "cured-resin"); prettify it for display. */
  tier: string | null
  category: { id: string; handle: string; name: string } | null
  /** Lowest price among in-stock sizes ("From $X"); null when unpriced. */
  from_price: number | null
  currency_code: string
  in_stock: boolean
  unit: string | null
  /** Plain-language explanation ("Because you bought Zatomic"). Never an effect claim. */
  reason?: string
  /** "co_purchase" | "similar" | "popular" | "history" | "recent" */
  basis?: string
}

export type BuyAgainCard = RecommendationCard & {
  /** The size last bought, with its current price and stock; null if that size no longer exists. */
  variant: RecommendationVariant | null
  /** Nearest in-stock size when `variant` is gone or out of stock. */
  alternative_variant: RecommendationVariant | null
  times_ordered: number
  last_ordered_at: string
  last_quantity: number
}

export type RecentOrder = {
  order_id: string
  /** Old order number for imported orders, else Medusa's display id. */
  display_id: string | number | null
  placed_at: string
  line_count: number
  /** Lines that are still published and in stock (what a reorder would add). */
  available_count: number
}

export type BuyAgain = {
  items: BuyAgainCard[]
  /** The customer's latest orders, newest first, for a "Reorder" button. */
  recent_orders: RecentOrder[]
}

export type ForYou = {
  items: RecommendationCard[]
  /** False for the cold-start "popular" list. */
  personalized: boolean
  based_on: { purchases: boolean; viewed: boolean }
}

export type ReorderLine = {
  product_id: string
  variant_id: string
  title: string
  variant_title: string
  quantity: number
}

export type ReorderSkipReason =
  | "no_longer_sold"
  | "size_unavailable"
  | "out_of_stock"
  | "could_not_add"

export type ReorderResult = {
  /** Empty string when nothing could be added and no cart was created. */
  cart_id: string
  cart_created: boolean
  added: ReorderLine[]
  /** Added with fewer units than the order had, because that is all that is in stock. */
  adjusted: (ReorderLine & { requested: number })[]
  skipped: {
    product_id: string | null
    title: string
    variant_title: string
    quantity: number
    reason: ReorderSkipReason
  }[]
}

/** `notice`: what happened to the cart that was there before, to be told as well. */
export type ReorderOutcome = (
  | ({ ok: true } & ReorderResult)
  | { ok: false; status: number; message: string }
) & { notice?: string }

// ---------------------------------------------------------------------------
// Requests

type NextFetchInit = RequestInit & {
  next?: { revalidate?: number | false; tags?: string[] }
}

const publishableKey = () => process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY

async function request(
  path: string,
  options: {
    method?: "GET" | "POST"
    query?: Record<string, string | number | undefined>
    body?: unknown
    authHeaders?: AuthHeaders
    cache?: NextFetchInit
  } = {}
): Promise<Response> {
  const url = new URL(path, getRuntimeBackendUrl())
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== "") url.searchParams.set(key, String(value))
  }
  const headers: Record<string, string> = { ...(options.authHeaders ?? {}) }
  const key = publishableKey()
  if (key) headers["x-publishable-api-key"] = key
  if (options.body !== undefined) headers["content-type"] = "application/json"
  const cacheInit = options.cache ?? { cache: "no-store" }
  // No server page render reads through this module: the product page's also-bought rail uses the bounded server
  // reader in ./also-bought-server. A static catalog render that imported a read from here would be unbounded on a
  // stale revalidation; lib/util/__tests__/request-budget.unit.spec.ts fails if one does.
  return fetch(url.toString(), {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    ...cacheInit,
  } as NextFetchInit)
}

async function readJson<T>(response: Response): Promise<T | null> {
  if (!response.ok) return null
  try {
    return (await response.json()) as T
  } catch {
    return null
  }
}

const hasAuth = (headers: AuthHeaders) => "authorization" in headers

// ---------------------------------------------------------------------------
// Endpoints

/**
 * "Customers also bought" for a product (public, edge-cacheable). Co-purchase
 * from paid orders when enough customers agree, otherwise similar products
 * (same category, brand or tier, close price, in stock); never empty.
 */
export async function getAlsoBought(
  productId: string,
  options: { limit?: number } = {}
): Promise<RecommendationCard[]> {
  if (!productId) return []
  try {
    const response = await request("/store/recommendations/also-bought", {
      query: { product_id: productId, limit: options.limit },
      cache: { next: { revalidate: 600, tags: ["recommendations"] } },
    })
    return (await readJson<{ items: RecommendationCard[] }>(response))?.items ?? []
  } catch {
    return []
  }
}

/** "Buy again": the signed-in customer's past products with the size last bought. Empty when signed out. */
export async function getBuyAgain(
  authHeaders: AuthHeaders,
  options: { limit?: number } = {}
): Promise<BuyAgain> {
  const empty: BuyAgain = { items: [], recent_orders: [] }
  if (!hasAuth(authHeaders)) return empty
  try {
    const response = await request("/store/recommendations/buy-again", {
      query: { limit: options.limit },
      authHeaders,
    })
    const body = await readJson<Partial<BuyAgain>>(response)
    return {
      items: body?.items ?? [],
      recent_orders: body?.recent_orders ?? [],
    }
  } catch {
    return empty
  }
}

/**
 * One-tap reorder: adds the still-available lines of one of the customer's
 * past orders to their current cart (see the file header for what the caller
 * must do afterwards). `cartId` is optional: without it the backend uses the
 * customer's newest open cart or creates one.
 */
export async function reorder(
  authHeaders: AuthHeaders,
  input: { orderId: string; cartId?: string | null }
): Promise<ReorderOutcome> {
  if (!hasAuth(authHeaders)) {
    return { ok: false, status: 401, message: "Sign in to reorder" }
  }
  try {
    const response = await request("/store/recommendations/reorder", {
      method: "POST",
      authHeaders,
      body: { order_id: input.orderId, ...(input.cartId ? { cart_id: input.cartId } : {}) },
    })
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { message?: string; code?: string } | null
      // message-ok: only a nonempty string from a 4xx refusal; 5xx always falls back (reorder-errors unit tests).
      let message = response.status >= 400 && response.status < 500 && typeof body?.message === "string" ? body.message.trim() : ""
      // A 400 is shown only when the reorder code tags it a shopper refusal (`reorder_refused`: locked cart,
      // order cancelled before payment). Other 400 texts are technical (Medusa uses `not_allowed` for
      // publishable-key errors too) and never reach a shopper.
      if (response.status === 400 && (body?.code !== "reorder_refused" || !message)) message = "That order can't be reordered."
      return { ok: false, status: response.status, message: message || "Could not reorder" }
    }
    return { ok: true, ...((await response.json()) as ReorderResult) }
  } catch {
    return { ok: false, status: 0, message: "Could not reach the store" }
  }
}

/**
 * "For you". Signed in (pass `authHeaders`): purchase history plus `viewed`.
 * Anonymous: pass the recently viewed ids (`readRecentlyViewed()`); with
 * neither it returns the popular list. Every item has a `reason`.
 */
export async function getForYou(
  options: { authHeaders?: AuthHeaders; viewed?: string[]; limit?: number } = {}
): Promise<ForYou> {
  const empty: ForYou = {
    items: [],
    personalized: false,
    based_on: { purchases: false, viewed: false },
  }
  try {
    // POST: the browsing list stays out of URLs, access logs and proxies (the
    // GET form with ?viewed= is deprecated by the backend).
    const response = await request("/store/recommendations/for-you", {
      method: "POST",
      body: {
        limit: options.limit,
        ...(options.viewed?.length ? { viewed: options.viewed.slice(0, MAX_RECENTLY_VIEWED) } : {}),
      },
      authHeaders: options.authHeaders,
    })
    const body = await readJson<Partial<ForYou>>(response)
    return body
      ? {
          items: body.items ?? [],
          personalized: !!body.personalized,
          based_on: body.based_on ?? empty.based_on,
        }
      : empty
  } catch {
    return empty
  }
}

/** Cards for the given product ids (published only), in the given order. Uses POST so the list stays out of URLs and logs. */
export async function getRecentlyViewedCards(ids: string[]): Promise<RecommendationCard[]> {
  const clean = Array.from(new Set(ids.filter(isProductId)))
  if (clean.length === 0) return []
  try {
    const cards: RecommendationCard[] = []
    // The endpoint bounds each request; hydration must still cover every supplied id.
    for (let at = 0; at < clean.length; at += MAX_RECENTLY_VIEWED) {
      const response = await request("/store/recommendations/recently-viewed", {
        method: "POST",
        body: { product_ids: clean.slice(at, at + MAX_RECENTLY_VIEWED) },
      })
      const body = await readJson<{ items: RecommendationCard[] }>(response)
      if (!body) return []
      cards.push(...(body.items ?? []))
    }
    return cards
  } catch {
    return []
  }
}
