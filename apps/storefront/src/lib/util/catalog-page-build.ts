import type { CardItem, CatalogCategory, CatalogItem } from "@lib/data/catalog"
import {
  applyFilters,
  buildFacet,
  emptyFilters,
  FACET_KEYS,
  Filters,
  hasPotencyData,
  sortItems,
} from "./catalog-filters"
import { CatalogPage, FacetMap, MAX_PAGE_SIZE, PAGE_SIZE, TierRail, TierView } from "./catalog-page"
import { hasAiFeelings } from "./feelings"

/**
 * The server-only maths of the listings: one page, and the tier rails. Kept apart from `catalog-page.ts` (types,
 * page sizes, scope parsing) because the browser imports that one and the route JS budget follows imports.
 */
/** The keys of `CardItem` (lib/data/catalog.ts): the compiler checks the two lists are the same. */
export const CARD_ITEM_KEYS = [
  "id", "handle", "title", "thumbnail", "photoCutout", "brand", "brands", "tierLabel", "strain", "potency", "currency",
  "soldOut", "variants", "onSale", "featured", "tier",
] as const satisfies readonly (keyof CardItem)[]
type MissingCardKey = Exclude<keyof CardItem, (typeof CARD_ITEM_KEYS)[number]>
export const cardKeysComplete: [MissingCardKey] extends [never] ? true : never = true

/** The keys a card reads (CARD_ITEM_KEYS), nothing else: what a listing page sends to the browser per tile. */
export const toCardItem = (item: CatalogItem): CardItem => {
  const card = {} as Record<string, unknown>
  for (const key of CARD_ITEM_KEYS) if (item[key] !== undefined) card[key] = item[key]
  return card as CardItem
}

export const buildCatalogPage = (
  scoped: CatalogItem[],
  filters: Filters,
  opts: { offset?: number; limit?: number; tierOrder?: string[] } = {}
): CatalogPage => {
  const offset = Math.max(0, Math.floor(opts.offset ?? 0))
  const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(opts.limit ?? PAGE_SIZE)))
  const facets = Object.fromEntries(
    FACET_KEYS.map((key) => [key, buildFacet(scoped, filters, key, key === "tier" ? opts.tierOrder : undefined)])
  ) as FacetMap
  const results = sortItems(applyFilters(scoped, filters), filters.sort)
  return {
    items: results.slice(offset, offset + limit).map(toCardItem),
    total: results.length,
    offset,
    facets,
    potencyAvailable: hasPotencyData(scoped),
    aiFeelings: hasAiFeelings(
      applyFilters(scoped, filters, "feeling"),
      facets.feeling.map((f) => f.value)
    ),
  }
}

const RAIL_SIZE = 20

export const buildTierView = (scoped: CatalogItem[], category: CatalogCategory): TierView => {
  const byTier = new Map<string, CatalogItem[]>()
  scoped.forEach((item) => {
    const key = item.tier ?? "__none"
    byTier.set(key, [...(byTier.get(key) ?? []), item])
  })
  const counts = new Map<string, { name: string; count: number }>()
  scoped.forEach((i) =>
    i.brands.forEach((b) => {
      const cur = counts.get(b.slug)
      counts.set(b.slug, { name: b.name, count: (cur?.count ?? 0) + 1 })
    })
  )
  const brands = Array.from(counts.entries())
    .map(([slug, v]) => ({ slug, ...v }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  const feelings = buildFacet(scoped, emptyFilters(), "feeling")
  const known = new Set(category.tiers.map((t) => t.slug))
  const rail = (slug: string, list: CatalogItem[]): TierRail => ({
    slug,
    count: list.length,
    items: list.filter((i) => !i.soldOut).slice(0, RAIL_SIZE).map(toCardItem),
  })
  return {
    feelings,
    aiFeelings: hasAiFeelings(scoped),
    subcategories: category.subcategories.filter((s) => scoped.some((i) => i.format === s.slug)),
    brands,
    tiers: category.tiers.map((tier) => rail(tier.slug, byTier.get(tier.slug) ?? [])),
    orphans: rail("__orphans", scoped.filter((i) => !i.tier || !known.has(i.tier))),
    visibleTiers: category.tiers
      .filter((tier) => (byTier.get(tier.slug) ?? []).some((item) => !item.soldOut))
      .map((t) => t.slug),
  }
}
