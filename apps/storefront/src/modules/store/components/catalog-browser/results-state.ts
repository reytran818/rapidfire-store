import type { CatalogPage } from "@lib/util/catalog-page"

/**
 * What the screen may say about the page it holds, given which filter state that page answers. `unknown` is a failed
 * fetch for a NEW filter state: the page on screen is the previous one, so its count and "no results" must not show.
 */
export const resultsView = (shownKey: string, key: string, failedKey: string | null, pendingFirst = false) => ({
  loading: pendingFirst || (shownKey !== key && failedKey !== key),
  unknown: shownKey !== key && failedKey !== null,
})

/** Append a "Load more" answer to the page already shown, without duplicates (a size sorted past the edge repeats). */
export const appendPage = (base: CatalogPage, next: CatalogPage): CatalogPage => {
  const seen = new Set(base.items.map((i) => i.id))
  return { ...next, offset: 0, items: [...base.items, ...next.items.filter((i) => !seen.has(i.id))] }
}
