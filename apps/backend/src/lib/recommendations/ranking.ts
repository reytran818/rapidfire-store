import { compareStrings } from "./normalize"
import type { Snapshot, SnapshotProduct } from "./types"

const maxPopularityCache = new WeakMap<Snapshot, number>()

export function maxPopularity(snapshot: Snapshot): number {
  let max = maxPopularityCache.get(snapshot)
  if (max === undefined) {
    max = Math.max(0, ...Object.values(snapshot.popularity))
    maxPopularityCache.set(snapshot, max)
  }
  return max
}

/** 0..1, logarithmic so one runaway best-seller does not flatten everything else. */
export function popularityScore(snapshot: Snapshot, id: string): number {
  const max = maxPopularity(snapshot)
  if (max <= 0) return 0
  return Math.log1p(snapshot.popularity[id] ?? 0) / Math.log1p(max)
}

/** 0..1: 1 for equal prices, 0 at a 3x difference or more, 0.3 when a price is unknown. */
export function priceSimilarity(a: number | null | undefined, b: number | null | undefined): number {
  if (!a || !b || a <= 0 || b <= 0) return 0.3
  return Math.max(0, 1 - Math.abs(Math.log(a / b)) / Math.log(3))
}

/** Deterministic popularity order: sales, featured, rating, title, id. */
export function comparePopular(snapshot: Snapshot) {
  return (a: SnapshotProduct, b: SnapshotProduct): number =>
    (snapshot.popularity[b.id] ?? 0) - (snapshot.popularity[a.id] ?? 0) ||
    Number(b.featured) - Number(a.featured) ||
    (b.rating ?? 0) - (a.rating ?? 0) ||
    compareStrings(a.title, b.title) ||
    compareStrings(a.id, b.id)
}

/** Snapshot candidates, most popular first. Current stock is checked after ranking. */
export function popularProducts(
  snapshot: Snapshot,
  filter: (p: SnapshotProduct) => boolean = () => true
): SnapshotProduct[] {
  return Object.values(snapshot.products)
    .filter(filter)
    .sort(comparePopular(snapshot))
}
