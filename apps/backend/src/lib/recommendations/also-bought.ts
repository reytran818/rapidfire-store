import { prettifySlug, compareStrings } from "./normalize"
import { comparePopular, popularityScore, popularProducts, priceSimilarity } from "./ranking"
import type { Snapshot, SnapshotProduct } from "./types"

export type RankedProduct = {
  product: SnapshotProduct
  basis: "co_purchase" | "similar" | "popular" | "history" | "recent"
  reason: string
}

/**
 * Fallback closeness of `candidate` to `source`. Same category is worth 3, more
 * than every other signal together (brand 0.6, tier 0.4, price up to 0.8, strain
 * 0.2, popularity under 0.1), so other categories only fill what the category
 * cannot.
 */
export function similarityScore(snapshot: Snapshot, source: SnapshotProduct, candidate: SnapshotProduct): number {
  const sameCategory = !!source.category_id && source.category_id === candidate.category_id
  const sameBrand = !!source.brand_slug && source.brand_slug === candidate.brand_slug
  const sameTier = !!source.tier && source.tier === candidate.tier
  const sameStrain = !!source.strain_type && source.strain_type === candidate.strain_type
  return (
    (sameCategory ? 3 : 0) +
    (sameBrand ? 0.6 : 0) +
    (sameTier ? 0.4 : 0) +
    0.8 * priceSimilarity(source.from_price, candidate.from_price) +
    (sameStrain ? 0.2 : 0) +
    0.05 * popularityScore(snapshot, candidate.id) +
    (candidate.featured ? 0.02 : 0)
  )
}

function similarReason(source: SnapshotProduct, candidate: SnapshotProduct): string {
  if (source.brand_slug && source.brand_slug === candidate.brand_slug && candidate.brand) {
    return `More from ${candidate.brand}`
  }
  if (source.tier && source.tier === candidate.tier && candidate.category_name) {
    return `More ${prettifySlug(candidate.tier)} ${candidate.category_name}`
  }
  if (source.category_id && source.category_id === candidate.category_id && candidate.category_name) {
    return `More in ${candidate.category_name}`
  }
  return "Popular right now"
}

/**
 * "Customers also bought" for one product.
 *
 * 1. Item-to-item co-purchase pairs from the snapshot. Those already cleared
 *    the privacy thresholds (>= 2 paid orders from >= 2 distinct customers)
 *    when the snapshot was built. Stock is checked live after ranking.
 * 2. Fallback: other products ranked by
 *    same category, same brand or tier, similar price, same strain type, then
 *    popularity. Categories with too few products spill into other
 *    categories at the bottom of the ranking.
 * 3. An unknown product id gets the most popular products.
 */
export function rankAlsoBought(
  snapshot: Snapshot,
  productId: string,
  options: { limit: number; exclude?: ReadonlySet<string> }
): RankedProduct[] {
  const { limit } = options
  const exclude = options.exclude ?? new Set<string>()
  const source = snapshot.products[productId]
  const chosen = new Set<string>([productId, ...exclude])
  const out: RankedProduct[] = []

  if (!source) {
    for (const product of popularProducts(snapshot)) {
      if (out.length >= limit) break
      if (chosen.has(product.id)) continue
      out.push({
        product,
        basis: "popular",
        reason: product.category_name ? `Popular in ${product.category_name}` : "Popular right now",
      })
    }
    return out
  }

  for (const entry of snapshot.co[productId] ?? []) {
    if (out.length >= limit) break
    const product = snapshot.products[entry.id]
    if (!product || chosen.has(product.id)) continue
    chosen.add(product.id)
    out.push({ product, basis: "co_purchase", reason: "Often bought together" })
  }

  if (out.length < limit) {
    const popular = comparePopular(snapshot)
    const candidates = Object.values(snapshot.products)
      .filter((p) => !chosen.has(p.id))
      .map((p) => ({ p, score: similarityScore(snapshot, source, p) }))
      .sort((a, b) => b.score - a.score || popular(a.p, b.p) || compareStrings(a.p.id, b.p.id))
    for (const { p } of candidates) {
      if (out.length >= limit) break
      out.push({ product: p, basis: "similar", reason: similarReason(source, p) })
    }
  }
  return out
}
