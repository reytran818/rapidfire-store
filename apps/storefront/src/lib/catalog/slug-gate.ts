/**
 * Unknown catalog address gate (docs/edge-caching.md "Unknown slugs").
 *
 * Product, category and brand pages are rendered on demand and then stored (Next page cache, then the edge). A page
 * that calls notFound() cannot report a 404 or change its Cache-Control, because the shell has already streamed
 * (loading.tsx) and next.config header rules do not know the status: an address nobody sells would come back as a
 * cacheable 200, and random addresses would each add a stored copy. So the middleware asks the backend first, for
 * those two route shapes only, and answers a real 404 with `private, no-store` for a slug the catalog does not have.
 *
 * Fails OPEN: a backend error or timeout on two attempts in a row lets the request through to the page (a real page never turns into a 404
 * because of an outage). Edge-runtime safe: fetch only, no Node APIs.
 */

import { NextResponse, type NextRequest } from "next/server"
import { attemptTimeout, FETCH_FLOOR_MS } from "../util/request-budget"

export type CatalogDetailKind = "product" | "category" | "brand"
export type CatalogDetail = { kind: CatalogDetailKind; key: string }

const SHAPES: Array<[CatalogDetailKind, RegExp]> = [
  ["product", /^\/[a-z]{2}\/products\/([^/]+)\/?$/i],
  ["category", /^\/[a-z]{2}\/categories\/(.+?)\/?$/i],
  ["brand", /^\/[a-z]{2}\/brands\/([^/]+)\/?$/i],
]

/** Which detail page a path is, and the slug it names. Null for every other path (including the `/brands` directory). */
export function classifyCatalogDetail(pathname: string): CatalogDetail | null {
  for (const [kind, re] of SHAPES) {
    const m = re.exec(pathname)
    if (!m) continue
    // "/US/products/…" is no address of ours: the page would find nothing and be stored once more per spelling.
    if (!/^\/[a-z]{2}\//.test(pathname)) return { kind, key: "\u0000malformed" }
    try {
      const key = decodeURIComponent(m[1])
      return key ? { kind, key } : null
    } catch {
      return { kind, key: "\u0000malformed" } // an undecodable slug cannot exist
    }
  }
  return null
}

export type SlugGateOptions = {
  backendUrl: string
  publishableKey: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  /** Absolute time (ms) no probe may pass: the middleware's share of the request budget (lib/util/request-budget.ts). */
  deadline?: number
  now?: () => number
  /** Runs work after the response (the middleware's `event.waitUntil`): the background recheck of a stale answer. */
  waitUntil?: (promise: Promise<unknown>) => void
}

/**
 * How long an answer is trusted, per process (middleware module state; review speed-catalog-pages finding 6).
 *
 * - A positive answer is trusted 5 minutes. The first request after that is answered from memory while ONE background
 *   recheck runs (after the response), so a slow backend never holds a page the Next cache already has. The recheck's
 *   answer replaces the old one; if it fails, the old answer is NOT extended: the next request waits for a new check.
 *   An answer older than POSITIVE_TTL_MS + STALE_SERVE_MS (10 minutes) is never served: the request waits.
 *   Worst case for an address that stopped existing: it keeps passing until the first request after its answer is
 *   5 minutes old, plus the requests that arrive while that one recheck runs (two probes of at most 1.5 s each); with
 *   no request in between, never on an answer older than 10 minutes. (It was 65 minutes before review finding 6.)
 * - A negative answer is trusted 30 seconds, and a missing answer is always awaited, so an unknown address still gets
 *   its 404 at once.
 * - When the backend cannot answer (two failed probes), the request passes to the page (fail open, as before) and that
 *   "could not tell" is remembered 30 seconds, so an outage costs one awaited check per address per 30 seconds instead
 *   of one per request. During an outage an address that does not exist therefore passes too (as it always did).
 * - Keyed `kind:key` (the store has one catalog for every country, so the country is not part of the key), at most
 *   MAX_ENTRIES entries; when full, the least recently used entry is dropped (never the whole memory).
 */
export const POSITIVE_TTL_MS = 5 * 60_000
export const STALE_SERVE_MS = 5 * 60_000
export const NEGATIVE_TTL_MS = 30_000
export const UNKNOWN_TTL_MS = 30_000
export const MAX_ENTRIES = 1000
type Entry = { exists: boolean | null; until: number; recheckFailed?: boolean }
const memo = new Map<string, Entry>()
const rechecking = new Set<string>()

export function resetSlugGateMemo() {
  memo.clear()
  rechecking.clear()
}

/** Entries kept, for tests. */
export const slugGateMemoSize = () => memo.size

const remember = (key: string, exists: boolean | null, now: number) => {
  memo.delete(key)
  memo.set(key, { exists, until: now + (exists === true ? POSITIVE_TTL_MS : exists === false ? NEGATIVE_TTL_MS : UNKNOWN_TTL_MS) })
  while (memo.size > MAX_ENTRIES) memo.delete(memo.keys().next().value!)
}

const touch = (key: string, entry: Entry) => {
  memo.delete(key)
  memo.set(key, entry)
}

/**
 * A brand is real when any published product carries it (including brands not yet listed in a category's
 * `metadata.brands`), so the answer comes from the backend's search index (GET /store/smart-search/brand-exists),
 * the same published-product source the brand page filters, never from a category list.
 */

/** true = exists, false = the catalog does not have it, null = could not tell (fail open). */
export async function catalogSlugExists(detail: CatalogDetail, opts: SlugGateOptions): Promise<boolean | null> {
  if (detail.key === "\u0000malformed") return false
  // Product and brand addresses follow the store's lowercase convention. Medusa category
  // handles are supplied strings, so resolve them exactly without imposing that convention.
  if (detail.kind !== "category" && (detail.key !== detail.key.toLowerCase() || detail.key !== detail.key.trim())) return false
  const now = (opts.now ?? Date.now)()
  const memoKey = `${detail.kind}:${detail.key}`
  const hit = memo.get(memoKey)
  if (hit && hit.until > now) {
    touch(memoKey, hit)
    return hit.exists
  }
  // A stale positive answer: served while exactly one recheck runs, never again after that recheck failed.
  if (hit?.exists === true && !hit.recheckFailed && now - hit.until <= STALE_SERVE_MS) {
    if (!rechecking.has(memoKey)) {
      rechecking.add(memoKey)
      // No deadline: this runs after the response.
      const recheck = askBackend(detail, { ...opts, deadline: undefined })
        .then((exists) => {
          if (exists !== null) remember(memoKey, exists, (opts.now ?? Date.now)())
          else if (memo.get(memoKey) === hit) hit.recheckFailed = true
        })
        .finally(() => rechecking.delete(memoKey))
      opts.waitUntil?.(recheck)
    }
    return true
  }
  const exists = await askBackend(detail, opts)
  remember(memoKey, exists, (opts.now ?? Date.now)())
  return exists
}

async function askBackend(detail: CatalogDetail, opts: SlugGateOptions): Promise<boolean | null> {
  const doFetch = opts.fetchImpl ?? fetch
  const q = encodeURIComponent
  const path =
    detail.kind === "product"
      ? `/store/products?handle=${q(detail.key)}&limit=1&fields=id`
      : detail.kind === "brand"
        ? `/store/smart-search/brand-exists?slug=${q(detail.key)}`
        : `/store/product-categories?handle=${q(detail.key)}&limit=1&fields=id`

  // One more attempt after a transient failure (network error, timeout, non-2xx, unreadable answer). A cold backend
  // or a worker restart failed the first probe often enough that an unknown brand came back as a page-rendered 200
  // (the page cannot report 404 once its shell streamed). Two failures still fail open.
  for (let attempt = 0; attempt < 2; attempt++) {
    // No time left in the middleware's budget: fail open (the page renders) rather than hold the request.
    const timeoutMs = attemptTimeout(opts.timeoutMs ?? 1500, opts.deadline, (opts.now ?? Date.now)())
    if (opts.deadline !== undefined && timeoutMs < FETCH_FLOOR_MS && timeoutMs < (opts.timeoutMs ?? 1500)) break
    const exists = await probe(doFetch, `${opts.backendUrl}${path}`, { ...opts, timeoutMs }, detail.kind)
    if (exists === null) continue
    return exists
  }
  return null
}

async function probe(
  doFetch: typeof fetch,
  url: string,
  opts: SlugGateOptions,
  kind: CatalogDetailKind
): Promise<boolean | null> {
  try {
    const res = await doFetch(url, {
      method: "GET",
      headers: { "x-publishable-api-key": opts.publishableKey },
      cache: "no-store",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 1500),
    })
    if (!res.ok) return null
    const json = (await res.json()) as {
      products?: unknown[]
      product_categories?: unknown[]
      exists?: unknown
    }
    if (kind === "brand" && typeof json.exists !== "boolean") return null
    return kind === "product"
      ? (json.products?.length ?? 0) > 0
      : kind === "brand"
        ? json.exists === true
        : (json.product_categories?.length ?? 0) > 0
  } catch {
    return null
  }
}

export const UNKNOWN_SLUG_CACHE_CONTROL = "private, no-cache, no-store, max-age=0, must-revalidate"

/** The route that renders the 404 body (src/app/api/unknown-address/route.ts) with its own Cache-Control. */
export const UNKNOWN_SLUG_PATH = "/api/unknown-address"

/**
 * The answer for a slug the catalog does not have: a rewrite to our own route handler, which answers 404 with a
 * Cache-Control no shared cache keeps. A rewrite to Next's `/_not-found` was tried and measured on a built server:
 * the prerendered page's `s-maxage=31536000` replaced the header set here, so the edge could keep each random
 * address for a year. A route handler's own headers are the ones sent.
 */
export function unknownSlugResponse(request: NextRequest): NextResponse {
  // From request.url, never nextUrl: nextUrl says "localhost" where the shop listens on 127.0.0.1. Next then takes the
  // rewrite for another server, and behind the HTTPS proxy its call there fails: a 500 in place of the 404.
  const res = NextResponse.rewrite(new URL(UNKNOWN_SLUG_PATH, request.url), { status: 404 })
  res.headers.set("Cache-Control", UNKNOWN_SLUG_CACHE_CONTROL)
  return res
}
