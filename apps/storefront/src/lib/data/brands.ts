import "server-only"

import { prettifySlug } from "@lib/util/strain"
import { getCatalogMeta, getCatalogSummary } from "./catalog"

export type BrandEntry = { slug: string; name: string; count: number }

/**
 * Every brand: the names come from the categories' brand metadata (the
 * original store's brand lists), merged with brands only seen on products.
 * Counts are products on the menu. No logos exist yet, so the storefront
 * renders wordmark tiles.
 */
export const listBrands = async (countryCode: string): Promise<BrandEntry[]> => {
  const [summary, meta] = await Promise.all([
    getCatalogSummary(countryCode),
    getCatalogMeta(),
  ])
  const map = new Map<string, BrandEntry>()
  meta.brands.forEach((b) => map.set(b.slug, { ...b, count: 0 }))
  summary.brands.forEach((b) => {
    map.set(b.slug, { slug: b.slug, name: meta.brandNames[b.slug] ?? prettifySlug(b.slug), count: b.count })
  })
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name))
}
