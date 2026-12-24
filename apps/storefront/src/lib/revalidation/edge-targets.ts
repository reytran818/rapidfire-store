import "server-only"

import { listCategoriesWithCounts, listCatalog } from "@lib/data/catalog"
import type { CatalogTargets } from "./cloudflare"

/** Every public product, category and brand of a region, for a full-sweep purge. Read from the (just expired) catalog crawl. */
export async function catalogTargets(country: string): Promise<CatalogTargets> {
  const [items, categories] = await Promise.all([listCatalog(country), listCategoriesWithCounts(country)])
  const brands = new Set<string>()
  for (const item of items) for (const b of item.brands) brands.add(b.slug)
  return {
    productHandles: items.map((i) => i.handle),
    categoryHandles: categories.map((c) => c.handle),
    brandSlugs: Array.from(brands),
  }
}
