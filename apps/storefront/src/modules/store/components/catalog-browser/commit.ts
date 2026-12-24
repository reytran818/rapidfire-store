import { Filters, replaceCatalogFilterUrl, serializeFilters } from "@lib/util/catalog-filters"

/** Overlay params (bag, product modal, menu ...) that a filter change must keep. */
const OVERLAY_PARAMS = ["product", "bag", "menu", "search", "address", "filters"]

/** The URL is the source of truth for filters: rewrite it (History API, no navigation) and keep any open overlay. */
export function commitFilters(pathname: string, next: Filters): void {
  const params = new URLSearchParams(window.location.search)
  const keep = new URLSearchParams()
  OVERLAY_PARAMS.forEach((p) => params.has(p) && keep.set(p, params.get(p)!))
  const merged = new URLSearchParams(serializeFilters(next))
  keep.forEach((v, k) => merged.set(k, v))
  const out = merged.toString()
  replaceCatalogFilterUrl(window, `${pathname}${out ? `?${out}` : ""}`)
}
