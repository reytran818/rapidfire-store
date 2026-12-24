import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ALSO_BOUGHT_DEFAULT_LIMIT } from "./config"
import { rankAlsoBought, RankedProduct } from "./also-bought"
import {
  aggregateHistory,
  buildBuyAgainCards,
  candidateProductIds,
  liveVariantIdsFor,
  summarizeRecentOrders,
} from "./buy-again"
import { overlayProduct, toCard } from "./cards"
import { iterateForYou, buildProfile } from "./for-you"
import { loadCurrentCatalog, loadLiveVariants } from "./live"
import { resolveOrderLines } from "./orders"
import { getSnapshot } from "./snapshot-store"
import { loadCustomerOrders, withPaidCheckTotals, QueryLike } from "./sources"
import type { RawOrder, RecommendationCard, Snapshot } from "./types"

type Scope = { resolve<T = unknown>(key: string): T }

/** Bound each live lookup while scanning until enough currently sellable cards are found. */
const CANDIDATE_BATCH_SIZE = 24

/** Public ranking from the snapshot, with uncached current sellability, price and stock. */
export async function alsoBought(scope: Scope, productId: string, limit = ALSO_BOUGHT_DEFAULT_LIMIT, salesChannelIds?: string[]) {
  const snapshot = await getSnapshot(scope)
  const candidates = rankAlsoBought(snapshot, productId, { limit: Object.keys(snapshot.products).length })
  return {
    product_id: productId,
    items: await liveCards(scope, snapshot, candidates, limit, salesChannelIds),
    generated_at: snapshot.built_at,
  }
}

async function liveCards(
  scope: Scope,
  snapshot: Snapshot,
  candidates: Iterable<RankedProduct>,
  limit: number,
  salesChannelIds?: string[]
): Promise<RecommendationCard[]> {
  const cards: RecommendationCard[] = []
  const iterator = candidates[Symbol.iterator]()
  while (cards.length < limit) {
    const batch: RankedProduct[] = []
    for (let i = 0; i < CANDIDATE_BATCH_SIZE; i++) {
      const next = iterator.next()
      if (next.done) break
      batch.push(next.value)
    }
    if (batch.length === 0) break
    const current = await loadCurrentCatalog(scope, snapshot, batch.map((r) => r.product.id), salesChannelIds)
    const ranked = batch.filter((r) => !!current.products[r.product.id])
    const live = await loadLiveVariants(scope, current, liveVariantIdsFor(ranked.map((r) => r.product.id), current))
    for (const r of ranked) {
      const product = overlayProduct(current.products[r.product.id], live)
      if (!product.in_stock || product.from_price === null) continue
      cards.push(toCard(product, snapshot.currency_code, { reason: r.reason, basis: r.basis }))
      if (cards.length >= limit) break
    }
  }
  return cards
}

/** Private: the signed-in customer's own orders, with live price and stock. */
export async function buyAgain(scope: Scope, customerId: string, limit: number, salesChannelIds?: string[]) {
  const full = await getSnapshot(scope)
  const query = scope.resolve<QueryLike>(ContainerRegistrationKeys.QUERY)
  const now = Date.now()
  const orders = await withPaidCheckTotals(scope, await loadCustomerOrders(query, customerId))
  // Resolve product ids first, then resolve native and legacy sizes against current membership.
  const productIds = orders.flatMap((order) => resolveOrderLines(order, full).map((line) => line.product_id))
  const snapshot = await loadCurrentCatalog(scope, full, productIds, salesChannelIds)
  const entries = aggregateHistory(orders, snapshot, now)
  const candidates = candidateProductIds(entries, snapshot, entries.length)
  const live = await loadLiveVariants(scope, snapshot, liveVariantIdsFor(candidates, snapshot))

  const items = buildBuyAgainCards(entries, snapshot, live, limit)
  return {
    items,
    recent_orders: summarizeRecentOrders(orders, snapshot, live, 3),
    count: items.length,
  }
}

/** Private: blends the customer's history with the viewed list. Either may be absent. */
export async function forYou(
  scope: Scope,
  options: { customerId: string | null; viewedIds: string[]; limit: number; salesChannelIds?: string[] }
) {
  const snapshot = await getSnapshot(scope)
  const now = Date.now()
  let orders: RawOrder[] = []
  if (options.customerId) {
    const query = scope.resolve<QueryLike>(ContainerRegistrationKeys.QUERY)
    orders = await withPaidCheckTotals(scope, await loadCustomerOrders(query, options.customerId))
  }
  // Reasons name source products too. Verify those identities in the same scope before personalizing.
  const anchorIds = [...options.viewedIds, ...orders.flatMap(order => resolveOrderLines(order, snapshot).map(line => line.product_id))]
  const anchors = await loadCurrentCatalog(scope, snapshot, anchorIds, options.salesChannelIds)
  const history = aggregateHistory(orders, anchors, now).filter((entry) => !!anchors.products[entry.product_id])
  const viewedIds = options.viewedIds.filter((id) => !!anchors.products[id])
  const profile = buildProfile(anchors, history, viewedIds)
  const ranked = iterateForYou(snapshot, profile)
  const items = await liveCards(scope, snapshot, ranked, options.limit, options.salesChannelIds)
  return {
    items,
    personalized: !profile.empty,
    based_on: {
      purchases: history.length > 0,
      viewed: viewedIds.length > 0,
    },
    count: items.length,
  }
}

/** Cards for the given product ids (published only), in the order given. */
export async function recentlyViewed(scope: Scope, ids: string[], salesChannelIds?: string[]) {
  const snapshot = await loadCurrentCatalog(scope, await getSnapshot(scope), ids, salesChannelIds)
  const products = ids.map((id) => snapshot.products[id]).filter((p): p is NonNullable<typeof p> => !!p)
  const live = await loadLiveVariants(scope, snapshot, liveVariantIdsFor(products.map((p) => p.id), snapshot))
  const items = products.map((p) => overlayProduct(p, live))
    .filter((p) => p.from_price !== null)
    .map((p) => toCard(p, snapshot.currency_code, { basis: "recent" }))
  return { items, count: items.length }
}
