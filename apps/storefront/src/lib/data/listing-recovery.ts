import "server-only"

import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external"
import { decodePathParams } from "next/dist/server/lib/router-utils/decode-path-params"
import { removeTrailingSlash } from "next/dist/shared/lib/router/utils/remove-trailing-slash"
import type { CatalogPage, CatalogScope } from "@lib/util/catalog-page"
import { lastCatalogChange, noteCatalogChange, resetCatalogChangeClock } from "./catalog-change-clock"

export { noteCatalogChange }

/**
 * What a store, category or brand page does when its listing read fails (lib/data/catalog-query.ts `queryListingPage`,
 * review speed-catalog-pages finding 1). Three cases, decided per render:
 *
 * 1. Next still holds a stored copy of the page (a background rebuild after the 5 minutes passed): the render THROWS.
 *    Next then keeps serving that copy and stores it again with a short retry (Next's response cache sets
 *    revalidate = min(max(old, 3), 30) on a failed rebuild). A good page is never replaced by an empty one.
 * 2. Next has no stored copy, but this process rendered the same listing successfully in the last 2 minutes and was told
 *    of no catalog change since (LAST_GOOD_MAX_AGE_MS). The page renders that last good listing, marked `stale`.
 * 3. Nothing to fall back on (a true first visit): the `unavailable` listing the browser fills itself.
 * 4. The check cannot tell ("unknown"): the render THROWS, as in case 1.
 *
 * Cases 2 and 3 are "degraded": the page is kept only DEGRADED_REVALIDATE_S, carries a marker in its HTML
 * (`data-listing-state`), and the next good render of the same address purges the edge copy (recoveryPurge).
 */

/**
 * "unknown" means the check could not tell (no render store, no readable cache, a platform or custom cache where a miss
 * proves nothing, development, a read that threw, a value it does not recognise). A failed listing read then THROWS like
 * case 1 (review speed-catalog-pages-fix1 finding 1): when in doubt, Next keeps whatever it stored and a true first visit
 * gets the existing error path, which is the behaviour before this file existed.
 */
export type StoredCopy = "none" | "good" | "degraded" | "unknown"

/** The marker a degraded listing writes into its HTML (catalog-browser/index.tsx). */
export const DEGRADED_MARKER = "data-listing-state="

/** The page address of a listing scope (decoded handle; the edge purge plan and the last good memory use it). */
export function listingPath(countryCode: string, scope: CatalogScope): string {
  if (scope === "all") return `/${countryCode}/store`
  if (scope.startsWith("category:")) return `/${countryCode}/categories/${scope.slice("category:".length)}`
  return `/${countryCode}/brands/${scope.slice("brand:".length)}`
}

/** The same address with the country left as a pattern, as the edge purge plan names pages. */
export function listingPattern(scope: CatalogScope): string {
  return listingPath("[countryCode]", scope)
}

/**
 * The key Next 15.5 stores a page under, built with Next's own functions: the request path (each segment percent-encoded,
 * as a browser sends it) through decodePathParams (decodes each segment, re-escapes / # ? and backslash) and
 * removeTrailingSlash, exactly as route-module.js `prepare` does before the app-page template uses it as ssgCacheKey.
 * Pinned and checked against the real cache by __tests__/listing-recovery-next-cache.unit.spec.ts.
 */
export function pageCacheKey(address: string): string {
  const encoded = address.split("/").map((segment) => encodeURIComponent(segment)).join("/")
  return removeTrailingSlash(decodePathParams(encoded))
}

type PageCache = {
  get?: unknown
  dev?: unknown
  minimalMode?: unknown
  hasCustomCacheHandler?: unknown
  disableForTestmode?: unknown
}

/** Classifies what Next's cache returned. Only a missing entry is "none"; only an APP_PAGE value with HTML is a copy. */
export function classifyStoredEntry(entry: unknown): StoredCopy {
  if (entry === null || entry === undefined) return "none"
  if (typeof entry !== "object") return "unknown"
  const value = (entry as { value?: unknown }).value
  if (!value || typeof value !== "object") return "unknown"
  const { kind, html } = value as { kind?: unknown; html?: unknown }
  if (kind !== "APP_PAGE" || typeof html !== "string") return "unknown"
  return html.includes(DEGRADED_MARKER) ? "degraded" : "good"
}

/**
 * Whether Next's page cache holds a copy of this address, and whether that copy is a degraded listing. Reads the same
 * incremental cache Next reads before it renders (memory first, then disk), only from inside a render. Fails to the safe
 * side: anything it cannot read for certain is "unknown" (see StoredCopy).
 *
 * Next 15.5.31 files each stored page under the route that renders it (route-cache-key.js `getResponseCacheOwner`) and
 * throws on a read that names none. The page being rendered is that route, so only ask for the address of this render.
 * A route handler (`/api/x/route`) renders no page: its own route would find nothing, which is not the same as "none".
 */
export async function storedPageCopy(address: string): Promise<StoredCopy> {
  try {
    const render = workAsyncStorage.getStore() as { incrementalCache?: PageCache; page?: unknown } | undefined
    const cache = render?.incrementalCache
    if (!cache || typeof cache.get !== "function") return "unknown"
    if (typeof render?.page !== "string" || !render.page.endsWith("/page")) return "unknown"
    // Minimal mode (a hosting platform's cache) and a custom handler keep pages where this process cannot see them,
    // development stores no pages, and test mode reads nothing: a miss there proves nothing.
    if (cache.dev || cache.minimalMode || cache.hasCustomCacheHandler || cache.disableForTestmode) return "unknown"
    const get = cache.get as (key: string, ctx: object) => Promise<unknown>
    const entry = await get.call(cache, pageCacheKey(address), {
      kind: "APP_PAGE",
      route: { kind: "APP_PAGE", sourceRoute: render.page },
      isRoutePPREnabled: false,
      isFallback: false,
    })
    return classifyStoredEntry(entry)
  } catch {
    return "unknown"
  }
}

/**
 * How long a successful listing may stand in for a failed read (case 2), and how many listings a process keeps
 * (review speed-catalog-pages-fix1 finding 2). Two minutes, and never across a catalog change this process was told
 * about (`noteCatalogChange`, called by /api/revalidate before it expires tags): a sale that just ended or a price that
 * just changed is never rendered from the remembered listing. Within those two minutes the page is no older than what
 * Next's own data cache may serve (300 s windows), so "a displayed price is a charged price" holds as it does elsewhere.
 */
export const LAST_GOOD_MAX_AGE_MS = 2 * 60_000
export const LAST_GOOD_MAX_ENTRIES = 300

const lastGood = new Map<string, { page: CatalogPage; at: number }>()

export function rememberGoodListing(path: string, page: CatalogPage, now = Date.now()): void {
  lastGood.delete(path)
  lastGood.set(path, { page, at: now })
  while (lastGood.size > LAST_GOOD_MAX_ENTRIES) lastGood.delete(lastGood.keys().next().value!)
}

export function lastGoodListing(path: string, now = Date.now()): CatalogPage | null {
  const hit = lastGood.get(path)
  if (!hit) return null
  const changedAt = lastCatalogChange()
  if (now - hit.at > LAST_GOOD_MAX_AGE_MS || (changedAt !== undefined && changedAt >= hit.at)) {
    lastGood.delete(path)
    return null
  }
  return { ...hit.page, stale: true }
}

export function resetListingRecovery(): void {
  lastGood.clear()
  resetCatalogChangeClock()
}

/** Seconds between the good render and the edge purge, so Next has stored the new copy the edge will refetch. */
export const RECOVERY_PURGE_DELAY_MS = 3000
