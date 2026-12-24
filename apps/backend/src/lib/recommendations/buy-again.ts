import {
  BUY_AGAIN_HALF_LIFE_DAYS,
  BUY_AGAIN_RECENCY_WEIGHT,
  FOR_YOU_PURCHASE_HALF_LIFE_DAYS,
} from "./config"
import { overlayProduct, toCard, toCardVariant, LiveVariantState } from "./cards"
import { compareStrings, daysBetween, toTime } from "./normalize"
import { isBuyAgainEligible, resolveOrderLines } from "./orders"
import type {
  CardVariant,
  RawOrder,
  RecommendationCard,
  Snapshot,
  SnapshotProduct,
  SnapshotVariant,
} from "./types"

/** What one customer bought of one product, across their eligible orders. */
export type PurchaseHistoryEntry = {
  product_id: string
  /** Distinct eligible orders containing the product. */
  orders: number
  quantity: number
  last_ordered_at: number
  last_order_id: string
  last_variant_id: string | null
  last_quantity: number
  last_unit_price: number | null
  /** Sum of 0.5^(days / half-life) over the orders (feeds For you). */
  recency_sum: number
  /** Buy again rank. */
  score: number
}

/**
 * Per product history from verified paid, non-draft orders.
 * Legacy lines are resolved through
 * the catalog's legacy id map. Newest first.
 *
 * Rank (documented, deterministic):
 *   score = orders + 2 * 0.5^(days since last order / 60)
 * so frequency counts one point per order and recency adds up to two more,
 * halving every 60 days. Ties: most recent order, then product id.
 */
export function aggregateHistory(
  orders: RawOrder[],
  catalog: Pick<Snapshot, "products" | "legacy_ids">,
  now: number
): PurchaseHistoryEntry[] {
  const sorted = orders
    .filter(isBuyAgainEligible)
    .map((order) => ({ order, at: toTime(order.created_at) }))
    .sort((a, b) => b.at - a.at || compareStrings(b.order.id, a.order.id))

  const byProduct = new Map<string, PurchaseHistoryEntry>()
  for (const { order, at } of sorted) {
    const seenInOrder = new Set<string>()
    for (const line of resolveOrderLines(order, catalog)) {
      let entry = byProduct.get(line.product_id)
      if (!entry) {
        entry = {
          product_id: line.product_id,
          orders: 0,
          quantity: 0,
          last_ordered_at: at,
          last_order_id: order.id,
          last_variant_id: line.variant_id,
          last_quantity: line.quantity,
          last_unit_price: line.unit_price,
          recency_sum: 0,
          score: 0,
        }
        byProduct.set(line.product_id, entry)
      }
      entry.quantity += line.quantity
      if (!seenInOrder.has(line.product_id)) {
        seenInOrder.add(line.product_id)
        entry.orders += 1
        entry.recency_sum += Math.pow(0.5, daysBetween(now, at) / FOR_YOU_PURCHASE_HALF_LIFE_DAYS)
      }
    }
  }

  for (const entry of byProduct.values()) {
    entry.score =
      entry.orders +
      BUY_AGAIN_RECENCY_WEIGHT * Math.pow(0.5, daysBetween(now, entry.last_ordered_at) / BUY_AGAIN_HALF_LIFE_DAYS)
  }
  return Array.from(byProduct.values()).sort(
    (a, b) => b.score - a.score || b.last_ordered_at - a.last_ordered_at || compareStrings(a.product_id, b.product_id)
  )
}

export type BuyAgainCard = RecommendationCard & {
  /** The size last bought, with its current price and stock. */
  variant: CardVariant | null
  /** Nearest in-stock size when the last-bought size is gone. */
  alternative_variant: CardVariant | null
  times_ordered: number
  last_ordered_at: string
  last_quantity: number
}

/** Nearest in-stock size by denomination, else the first in-stock size. */
export function nearestInStock(
  variants: SnapshotVariant[],
  target: SnapshotVariant | null
): SnapshotVariant | null {
  const inStock = variants.filter((v) => v.in_stock)
  if (inStock.length === 0) return null
  if (target?.denomination) {
    const t = target.denomination
    return [...inStock].sort(
      (a, b) =>
        Math.abs(Math.log((a.denomination ?? t) / t)) - Math.abs(Math.log((b.denomination ?? t) / t)) ||
        compareStrings(a.id, b.id)
    )[0]
  }
  return inStock[0]
}

export function candidateProductIds(
  entries: PurchaseHistoryEntry[],
  snapshot: Snapshot,
  max: number
): string[] {
  const ids: string[] = []
  for (const entry of entries) {
    if (ids.length >= max) break
    if (snapshot.products[entry.product_id]) ids.push(entry.product_id)
  }
  return ids
}

/**
 * Buy again cards: published products that are still in stock (live), most
 * recent and most frequent first, each with the size last bought.
 */
export function buildBuyAgainCards(
  entries: PurchaseHistoryEntry[],
  snapshot: Snapshot,
  live: ReadonlyMap<string, LiveVariantState> | null,
  limit: number
): BuyAgainCard[] {
  const cards: BuyAgainCard[] = []
  for (const entry of entries) {
    if (cards.length >= limit) break
    const base = snapshot.products[entry.product_id]
    if (!base) continue
    const product: SnapshotProduct = overlayProduct(base, live)
    if (!product.in_stock) continue
    const last = product.variants.find((v) => v.id === entry.last_variant_id) ?? null
    const lastInStock = last?.in_stock ?? false
    const alternative = lastInStock ? null : nearestInStock(product.variants, last)
    cards.push({
      ...toCard(product, snapshot.currency_code, { reason: "You bought this before", basis: "history" }),
      variant: last ? toCardVariant(last, product, snapshot.currency_code) : null,
      alternative_variant: alternative ? toCardVariant(alternative, product, snapshot.currency_code) : null,
      times_ordered: entry.orders,
      last_ordered_at: new Date(entry.last_ordered_at).toISOString(),
      last_quantity: entry.last_quantity,
    })
  }
  return cards
}

export type RecentOrderSummary = {
  order_id: string
  display_id: string | number | null
  placed_at: string
  /** Product lines in the order. */
  line_count: number
  /** Lines that are still published and in stock. */
  available_count: number
}

/** The customer's latest orders a one-tap "reorder" can use. */
export function summarizeRecentOrders(
  orders: RawOrder[],
  snapshot: Snapshot,
  live: ReadonlyMap<string, LiveVariantState> | null,
  count: number
): RecentOrderSummary[] {
  return orders
    .filter(isBuyAgainEligible)
    .sort((a, b) => toTime(b.created_at) - toTime(a.created_at) || compareStrings(b.id, a.id))
    .slice(0, count)
    .map((order) => {
      const lines = resolveOrderLines(order, snapshot)
      const available = lines.filter((line) => {
        const product = snapshot.products[line.product_id]
        if (!product || !line.variant_id) return false
        const state = live?.get(line.variant_id)
        const variant = product.variants.find((v) => v.id === line.variant_id)
        return live ? !!state?.in_stock && state.price !== null : !!variant?.in_stock
      })
      return {
        order_id: order.id,
        display_id: order.custom_display_id ?? order.display_id ?? null,
        placed_at: new Date(toTime(order.created_at)).toISOString(),
        line_count: lines.length,
        available_count: available.length,
      }
    })
}

/** Variant ids whose live state a buy-again response needs. */
export function liveVariantIdsFor(
  productIds: string[],
  snapshot: Snapshot,
  extraVariantIds: string[] = []
): string[] {
  const ids = new Set(extraVariantIds)
  for (const id of productIds) {
    for (const v of snapshot.products[id]?.variants ?? []) ids.add(v.id)
  }
  return Array.from(ids)
}
