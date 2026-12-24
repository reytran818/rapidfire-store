import "server-only"

import { unstable_rethrow } from "next/navigation"
import { after } from "next/server"
import { cache } from "react"
import { createCloudflarePurge } from "@lib/revalidation/cloudflare"
import { purgeCatalogEdge } from "@lib/revalidation/edge"
import { CatalogPage, CatalogScope, scopeItems, TierView, unavailablePage } from "@lib/util/catalog-page"
import { buildCatalogPage, buildTierView } from "@lib/util/catalog-page-build"
import { DEGRADED_REVALIDATE_S, keepBriefly } from "@lib/util/keep-briefly"
import { emptyFilters, type Filters } from "@lib/util/catalog-filters"
import { CatalogCategory, CatalogItem, getCatalogMeta, listCatalog, listCatalogForApi } from "./catalog"
import {
  lastGoodListing,
  listingPath,
  listingPattern,
  rememberGoodListing,
  RECOVERY_PURGE_DELAY_MS,
  storedPageCopy,
  type StoredCopy,
} from "./listing-recovery"

/**
 * Server side of the listings (store, category, brand). The whole catalog stays on the server: callers get one page,
 * the facet counts for the current filters and, for a tiered category, the tier rails. Filters, sort and q are applied
 * here with the same functions the browser used to run. Reads the same cached crawl (and so the same cache tags) as
 * `listCatalog`; it adds no tag of its own.
 */

/** The category a scope names, from the categories the store knows. */
export const categoryOfScope = async (scope: CatalogScope): Promise<CatalogCategory | null> => {
  if (!scope.startsWith("category:")) return null
  const handle = scope.slice("category:".length)
  const { categories } = await getCatalogMeta()
  return categories.find((c) => c.handle === handle) ?? null
}

/** The products a scope is about. A category scope asks the backend for that category, as the category page always did. */
export const scopedCatalog = async (
  countryCode: string,
  scope: CatalogScope,
  opts: { memo?: boolean } = {}
): Promise<CatalogItem[] | null> => {
  // Only the listing API (`memo`) may use the short per-process index; page renders always read the data cache.
  const list = opts.memo ? listCatalogForApi : listCatalog
  if (scope.startsWith("category:")) {
    const category = await categoryOfScope(scope)
    return category ? list(countryCode, category.id) : null
  }
  return scopeItems(await list(countryCode), scope)
}

export const queryCatalogPage = async (
  countryCode: string,
  scope: CatalogScope,
  filters: Filters,
  opts: { offset?: number; limit?: number; memo?: boolean } = {}
): Promise<CatalogPage | null> => {
  const scoped = await scopedCatalog(countryCode, scope, { memo: opts.memo })
  if (!scoped) return null
  const category = await categoryOfScope(scope)
  return buildCatalogPage(scoped, filters, { ...opts, tierOrder: category?.tiers.map((t) => t.slug) })
}

export const queryTierView = async (countryCode: string, scope: CatalogScope): Promise<TierView | null> => {
  const category = await categoryOfScope(scope)
  if (!category || category.tiers.length === 0) return null
  const scoped = await scopedCatalog(countryCode, scope)
  return scoped ? buildTierView(scoped, category) : null
}

export { DEGRADED_REVALIDATE_S, keepBriefly }

/** Purges the edge copy of one listing address once a good render replaced a degraded one (off without Cloudflare). */
const purgeListingEdge = async (scope: CatalogScope) => {
  await new Promise((resolve) => setTimeout(resolve, RECOVERY_PURGE_DELAY_MS))
  await purgeCatalogEdge({ tags: [], paths: [listingPattern(scope)] }, createCloudflarePurge(process.env))
}

export type ListingDeps = {
  storedCopy: (path: string) => Promise<StoredCopy>
  /** Runs work after the response (Next `after`). */
  later: (work: () => Promise<unknown>) => void
  purge: (scope: CatalogScope) => Promise<void>
}

const defaultDeps: ListingDeps = {
  storedCopy: storedPageCopy,
  later: (work) => {
    try {
      after(() => work().catch(() => undefined))
    } catch {
      // Outside a request (a script or a test): nothing runs after the response.
    }
  },
  purge: purgeListingEdge,
}

/** A brand page degrades only for a brand the catalog names; any other address keeps the uncached error path. */
const knownBrand = async (scope: CatalogScope): Promise<boolean> => {
  if (!scope.startsWith("brand:")) return true
  const meta = await getCatalogMeta().catch(() => null)
  return Boolean(meta?.brandNames?.[scope.slice("brand:".length)])
}

const isDefaultView = (filters: Filters): boolean => JSON.stringify(filters) === JSON.stringify(emptyFilters())

/**
 * The listing a static store, category or brand page renders (the failure cases are in listing-recovery.ts).
 * A successful read is returned as it is; when the address had a degraded copy stored, its edge copy is purged after
 * the response. A failed read throws when Next still holds a copy of the page, when the check cannot tell ("unknown")
 * or when the brand is unknown; it renders the last good listing of this process when there is one, and otherwise the
 * `unavailable` listing the browser fills (use-catalog-results.ts). An unknown category is still null (the page's 404
 * path).
 *
 * The stored-copy check starts with the render and is not awaited on the good path: it is read after the response
 * (`deps.later`), so the render never waits on Next reading the stored HTML from disk (review speed-catalog-pages-fix1
 * finding 7). It starts before the listing read so it sees the copy from before this render; Next stores the new copy
 * only after the render ends.
 */
export const queryListingPage = async (
  countryCode: string,
  scope: CatalogScope,
  filters: Filters,
  deps: ListingDeps = defaultDeps
): Promise<CatalogPage | null> => {
  const path = listingPath(countryCode, scope)
  const defaultView = isDefaultView(filters)
  const stored = deps.storedCopy(path).catch((): StoredCopy => "unknown")
  try {
    const page = await queryCatalogPage(countryCode, scope, filters)
    if (page) {
      // Only the default view is what the page at this address shows (finding 6): a filtered result is never remembered.
      if (defaultView) {
        rememberGoodListing(path, page)
        deps.later(async () => {
          if ((await stored) === "degraded") await deps.purge(scope)
        })
      }
    }
    return page
  } catch (error) {
    unstable_rethrow(error) // Next's own control flow (not found, dynamic bailout) is never a degraded listing
    if ((await stored) !== "none") throw error // Next keeps serving the stored copy, or the check could not tell
    if (!(await knownBrand(scope))) throw error // a made-up brand address is never stored as a 200 page
    await keepBriefly("listing")
    return (defaultView ? lastGoodListing(path) : null) ?? unavailablePage()
  }
}

/** The default view of a listing page, shared by the page and its metadata (one read per render). */
export const listingForPage = cache((countryCode: string, scope: CatalogScope) =>
  queryListingPage(countryCode, scope, emptyFilters())
)

/** robots noindex while a page shows a degraded listing, so a crawler never indexes an empty or stale menu. */
export const listingRobots = async (countryCode: string, scope: CatalogScope): Promise<{ noindex?: boolean }> => {
  const page = await listingForPage(countryCode, scope).catch((error) => {
    unstable_rethrow(error) // Next's own control flow is never swallowed (finding 6)
    return null
  })
  return page?.unavailable || page?.stale ? { noindex: true } : {}
}

/** The tier rails of a category page, or none when they cannot be read (the listing then renders as a plain grid). */
export const queryTierViewOrNone = (countryCode: string, scope: CatalogScope): Promise<TierView | null> =>
  queryTierView(countryCode, scope).catch(async (error) => {
    unstable_rethrow(error)
    await keepBriefly("tier rails", { bounded: true })
    return null
  })
