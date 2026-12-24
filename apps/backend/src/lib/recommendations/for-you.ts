import {
  FOR_YOU_BRAND_PENALTY,
  FOR_YOU_CATEGORY_PENALTY,
  FOR_YOU_PURCHASE_WEIGHT,
  FOR_YOU_VIEW_POSITION_DECAY,
  FOR_YOU_VIEW_WEIGHT,
  FOR_YOU_WEIGHTS,
} from "./config"
import type { PurchaseHistoryEntry } from "./buy-again"
import { compareStrings } from "./normalize"
import { comparePopular, popularityScore, priceSimilarity } from "./ranking"
import type { RankedProduct } from "./also-bought"
import type { Snapshot, SnapshotProduct } from "./types"

type Anchor = {
  product: SnapshotProduct
  weight: number
  kind: "bought" | "viewed"
}

export type TasteProfile = {
  category: Map<string, number>
  brand: Map<string, number>
  strain: Map<string, number>
  tier: Map<string, number>
  /** Weighted mean of ln(price), or null without any price signal. */
  logPrice: number | null
  anchors: Anchor[]
  known: Set<string>
  empty: boolean
}

function add(map: Map<string, number>, key: string | null, weight: number) {
  if (key) map.set(key, (map.get(key) ?? 0) + weight)
}

/**
 * Taste profile from purchases (weight 3 per order, halving every 90 days)
 * and the recently viewed list (weight 1, times 0.9 per position, newest
 * first). Purchases and views both count towards preferred category, brand,
 * strain type, tier and price band.
 */
export function buildProfile(
  snapshot: Snapshot,
  history: PurchaseHistoryEntry[],
  viewedIds: string[]
): TasteProfile {
  const profile: TasteProfile = {
    category: new Map(),
    brand: new Map(),
    strain: new Map(),
    tier: new Map(),
    logPrice: null,
    anchors: [],
    known: new Set(),
    empty: true,
  }
  let priceWeight = 0
  let priceSum = 0

  const count = (product: SnapshotProduct, weight: number, price: number | null, kind: Anchor["kind"]) => {
    add(profile.category, product.category_id, weight)
    add(profile.brand, product.brand_slug, weight)
    add(profile.strain, product.strain_type, weight)
    add(profile.tier, product.tier, weight)
    if (price && price > 0) {
      priceSum += Math.log(price) * weight
      priceWeight += weight
    }
    profile.anchors.push({ product, weight, kind })
    profile.empty = false
  }

  for (const entry of history) {
    profile.known.add(entry.product_id)
    const product = snapshot.products[entry.product_id]
    if (!product) continue
    const price = entry.last_unit_price ?? product.from_price
    count(product, FOR_YOU_PURCHASE_WEIGHT * entry.recency_sum, price, "bought")
  }
  viewedIds.forEach((id, index) => {
    profile.known.add(id)
    const product = snapshot.products[id]
    if (!product) return
    count(product, FOR_YOU_VIEW_WEIGHT * Math.pow(FOR_YOU_VIEW_POSITION_DECAY, index), product.from_price, "viewed")
  })

  if (priceWeight > 0) profile.logPrice = priceSum / priceWeight
  profile.anchors.sort((a, b) => b.weight - a.weight || compareStrings(a.product.id, b.product.id))
  return profile
}

function affinity(map: Map<string, number>, key: string | null): number {
  if (!key || map.size === 0) return 0
  const max = Math.max(...map.values())
  return max > 0 ? (map.get(key) ?? 0) / max : 0
}

export function scoreCandidate(snapshot: Snapshot, profile: TasteProfile, p: SnapshotProduct): number {
  const W = FOR_YOU_WEIGHTS
  const priceFit =
    profile.logPrice === null ? 0 : priceSimilarity(Math.exp(profile.logPrice), p.from_price)
  return (
    W.category * affinity(profile.category, p.category_id) +
    W.brand * affinity(profile.brand, p.brand_slug) +
    W.strain * affinity(profile.strain, p.strain_type) +
    W.tier * affinity(profile.tier, p.tier) +
    W.price * priceFit +
    W.popularity * popularityScore(snapshot, p.id) +
    (p.featured ? W.featured : 0)
  )
}

/**
 * The explanation for one pick. Built only from facts about the shopper's
 * own history and the catalog (names, brand, category): never an effect
 * claim.
 *  - same brand as something they bought/viewed, or same category AND tier
 *    or strain type: "Because you bought X" / "Because you viewed X"
 *  - otherwise "Popular in <Category>" (also the cold-start reason)
 */
export function reasonFor(profile: TasteProfile, p: SnapshotProduct): string {
  const verb = (a: Anchor) => (a.kind === "bought" ? "bought" : "viewed")
  const brandAnchor = p.brand_slug
    ? profile.anchors.find((a) => a.product.brand_slug === p.brand_slug)
    : undefined
  if (brandAnchor) return `Because you ${verb(brandAnchor)} ${brandAnchor.product.title}`
  const closeAnchor = profile.anchors.find(
    (a) =>
      !!p.category_id &&
      a.product.category_id === p.category_id &&
      ((!!p.tier && a.product.tier === p.tier) || (!!p.strain_type && a.product.strain_type === p.strain_type))
  )
  if (closeAnchor) return `Because you ${verb(closeAnchor)} ${closeAnchor.product.title}`
  return p.category_name ? `Popular in ${p.category_name}` : "Popular right now"
}

/**
 * Ranks candidates the shopper has not bought or viewed. Stock is checked live after ranking.
 * Greedy selection with variety: each pick lowers the score of further
 * products from the same category (0.12 each) or brand (0.10 each), so the
 * list mixes categories and brands instead of ten near-identical items.
 * Fully deterministic: ties fall back to popularity order, then id.
 */
export function rankForYou(
  snapshot: Snapshot,
  profile: TasteProfile,
  options: { limit: number }
): RankedProduct[] {
  const out: RankedProduct[] = []
  if (options.limit <= 0) return out
  for (const candidate of iterateForYou(snapshot, profile)) {
    out.push(candidate)
    if (out.length >= options.limit) break
  }
  return out
}

/** Rank on demand so live filtering can keep scanning without ranking the entire catalog eagerly. */
export function* iterateForYou(snapshot: Snapshot, profile: TasteProfile): Generator<RankedProduct> {
  const popular = comparePopular(snapshot)
  const pool = Object.values(snapshot.products)
    .filter((p) => !profile.known.has(p.id))
    .map((p) => ({ p, score: scoreCandidate(snapshot, profile, p) }))
  const categoryCount = new Map<string, number>()
  const brandCount = new Map<string, number>()
  while (pool.length > 0) {
    let bestIndex = 0
    let best = -Infinity
    for (let i = 0; i < pool.length; i++) {
      const { p, score } = pool[i]
      const adjusted =
        score -
        FOR_YOU_CATEGORY_PENALTY * (p.category_id ? categoryCount.get(p.category_id) ?? 0 : 0) -
        FOR_YOU_BRAND_PENALTY * (p.brand_slug ? brandCount.get(p.brand_slug) ?? 0 : 0)
      if (adjusted > best + 1e-12 || (Math.abs(adjusted - best) <= 1e-12 && popular(p, pool[bestIndex].p) < 0)) {
        best = adjusted
        bestIndex = i
      }
    }
    const [{ p }] = pool.splice(bestIndex, 1)
    if (p.category_id) categoryCount.set(p.category_id, (categoryCount.get(p.category_id) ?? 0) + 1)
    if (p.brand_slug) brandCount.set(p.brand_slug, (brandCount.get(p.brand_slug) ?? 0) + 1)
    yield {
      product: p,
      basis: profile.empty ? "popular" : "history",
      reason: reasonFor(profile, p),
    }
  }
}
