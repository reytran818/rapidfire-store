import type { CardItem, CatalogItem } from "@lib/data/catalog"
import type { FacetKey, FacetOption } from "./catalog-filters"
import { brandKey } from "./brand-slugs"

/**
 * One page of a listing, computed on the server. The browser never receives the whole catalog: it gets the 48 tiles it
 * shows, the total, and the facet counts for the current filters, and asks `/api/catalog` for the next page or for
 * another filter state. The maths is the same `applyFilters` / `buildFacet` / `sortItems` the browser used to run, so
 * shoppers see the same results, counts and chips.
 */
export const PAGE_SIZE = 48
export const MAX_PAGE_SIZE = 96

export type FacetMap = Record<FacetKey, FacetOption[]>

export type CatalogScope = "all" | `category:${string}` | `brand:${string}`

/** Medusa category handles are supplied strings, not kebab-case slugs. Resolve the exact
 * handle against catalog metadata on the server. Brands retain the store's brandKey format. */
export const parseScope = (raw: string | null | undefined): CatalogScope | null => {
  if (raw === "all") return raw
  if (raw?.startsWith("category:") && raw.length > "category:".length) return raw as CatalogScope
  if (raw?.startsWith("brand:")) {
    const key = raw.slice("brand:".length)
    if (brandKey(key) === key) return raw as CatalogScope
  }
  return null
}

/** The products a listing is about, before any shopper filter. */
export const scopeItems = (all: CatalogItem[], scope: CatalogScope): CatalogItem[] => {
  if (scope === "all") return all
  const separator = scope.indexOf(":")
  const kind = scope.slice(0, separator)
  const key = scope.slice(separator + 1)
  return kind === "category"
    ? all.filter((i) => i.category?.handle === key)
    : all.filter((i) => i.brands.some((b) => b.slug === key))
}

export type CatalogPage = {
  /** Tiles of this page, already filtered and sorted (sold out last), with only the keys a card reads. */
  items: CardItem[]
  /** Everything that matches the filters, not just this page. */
  total: number
  offset: number
  facets: FacetMap
  /** Whether enough products carry real lab potency to offer the potency sort and facet. */
  potencyAvailable: boolean
  /** Whether any shown feeling comes from the reviewed AI suggestion (the "Not lab tested" note). */
  aiFeelings: boolean
  /**
   * The server render could not read the listing (slow or failing backend): the page is answered anyway, without
   * tiles, and the browser asks /api/catalog for this view (use-catalog-results.ts). Never a stored "no products".
   */
  unavailable?: boolean
  /**
   * The server read failed and the page shows the last listing this process read successfully (catalog-query.ts,
   * listing-recovery.ts case 2): real tiles, possibly a few minutes old. The browser asks for the current view at once.
   */
  stale?: boolean
}

/** The listing a page renders when its server read failed (lib/data/catalog-query.ts `queryListingPage`). */
export const unavailablePage = (): CatalogPage => ({
  items: [],
  total: 0,
  offset: 0,
  facets: { feeling: [], strain: [], category: [], tier: [], format: [], brand: [], potency: [] },
  potencyAvailable: false,
  aiFeelings: false,
  unavailable: true,
})

export type TierRail = { slug: string; count: number; items: CardItem[] }

/** What the tiered category page (no filter chosen yet) shows: chips and one rail per tier. */
export type TierView = {
  feelings: FacetOption[]
  aiFeelings: boolean
  subcategories: { slug: string; name: string }[]
  brands: { slug: string; name: string; count: number }[]
  tiers: TierRail[]
  /** Products whose tier is not one of the category's tiers. */
  orphans: TierRail
  /** Slugs of the first tiers that have something in stock (they load their photos eagerly). */
  visibleTiers: string[]
}
