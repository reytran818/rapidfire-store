/**
 * When this process last heard of a catalog change (price, stock, publication; /api/revalidate notes it before it expires
 * any tag). The last good listing (listing-recovery.ts) never stands in for a failed read once a change arrived after it
 * was read (review speed-catalog-pages-fix1 finding 2). Kept on globalThis so a route handler and a page render share one
 * clock even if their bundles hold separate copies of this module.
 */
const CLOCK = Symbol.for("rapidfire.catalog-change-at")
const holder = globalThis as unknown as { [CLOCK]?: number }

export function noteCatalogChange(now = Date.now()): void {
  holder[CLOCK] = now
}

export function lastCatalogChange(): number | undefined {
  return holder[CLOCK]
}

export function resetCatalogChangeClock(): void {
  delete holder[CLOCK]
}
