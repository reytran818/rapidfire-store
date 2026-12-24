import {
  MAX_PAIRS_PER_PRODUCT,
  MAX_PRODUCTS_PER_PAIRING_ORDER,
  MIN_PAIR_CUSTOMERS,
  MIN_PAIR_ORDERS,
} from "./config"
import { compareStrings } from "./normalize"
import type { CoEntry } from "./types"

export type PairingOrder = {
  /** Distinct buyer (customer id, or the order itself for guests). */
  buyer: string
  /** Distinct published products in the paid order. */
  products: string[]
}

export type PairingOptions = {
  minOrders?: number
  minCustomers?: number
  maxPairsPerProduct?: number
  maxProductsPerOrder?: number
}

export type PairingResult = {
  /** Per product: partners that cleared BOTH privacy thresholds, best first. */
  co: Record<string, CoEntry[]>
  /**
   * Per product: paid orders, but only for products bought by at least
   * `minCustomers` distinct buyers (otherwise omitted), so one customer's
   * single purchase never moves a ranking.
   */
  popularity: Record<string, number>
}

/**
 * Item-to-item co-occurrence from paid orders.
 *
 * Privacy rule (k-anonymity): a pair is kept only when at least `minOrders`
 * distinct orders contain both products AND those orders come from at least
 * `minCustomers` distinct customers, so a single customer's repeat purchases
 * can never expose what they buy. Only aggregates leave this function: no
 * order, customer or per-pair buyer is returned, and the response layer never
 * shows the counts.
 *
 * Ranking: cosine similarity count / sqrt(orders(a) * orders(b)) so a
 * best-seller does not appear next to everything, then raw count, then
 * product id (fully deterministic).
 */
export function computeCoOccurrence(
  orders: PairingOrder[],
  options: PairingOptions = {}
): PairingResult {
  const minOrders = options.minOrders ?? MIN_PAIR_ORDERS
  const minCustomers = options.minCustomers ?? MIN_PAIR_CUSTOMERS
  const maxPairs = options.maxPairsPerProduct ?? MAX_PAIRS_PER_PRODUCT
  const maxProducts = options.maxProductsPerOrder ?? MAX_PRODUCTS_PER_PAIRING_ORDER

  const productOrders = new Map<string, number>()
  const productBuyers = new Map<string, Set<string>>()
  const pairs = new Map<string, { orders: number; buyers: Set<string> }>()

  for (const order of orders) {
    const products = Array.from(new Set(order.products)).sort(compareStrings)
    for (const id of products) {
      productOrders.set(id, (productOrders.get(id) ?? 0) + 1)
      let buyers = productBuyers.get(id)
      if (!buyers) productBuyers.set(id, (buyers = new Set()))
      buyers.add(order.buyer)
    }
    if (products.length < 2 || products.length > maxProducts) continue
    for (let i = 0; i < products.length; i++) {
      for (let j = i + 1; j < products.length; j++) {
        const key = `${products[i]}|${products[j]}`
        let pair = pairs.get(key)
        if (!pair) pairs.set(key, (pair = { orders: 0, buyers: new Set() }))
        pair.orders += 1
        pair.buyers.add(order.buyer)
      }
    }
  }

  const co: Record<string, CoEntry[]> = {}
  for (const [key, pair] of pairs) {
    if (pair.orders < minOrders || pair.buyers.size < minCustomers) continue
    const [a, b] = key.split("|")
    const score = pair.orders / Math.sqrt((productOrders.get(a) ?? 1) * (productOrders.get(b) ?? 1))
    ;(co[a] ??= []).push({ id: b, count: pair.orders, score })
    ;(co[b] ??= []).push({ id: a, count: pair.orders, score })
  }
  for (const id of Object.keys(co)) {
    co[id].sort((x, y) => y.score - x.score || y.count - x.count || compareStrings(x.id, y.id))
    co[id] = co[id]
      .slice(0, maxPairs)
      .map((entry) => ({ ...entry, score: Math.round(entry.score * 10000) / 10000 }))
  }

  const popularity: Record<string, number> = {}
  for (const [id, count] of productOrders) {
    if ((productBuyers.get(id)?.size ?? 0) >= minCustomers) popularity[id] = count
  }
  return { co, popularity }
}
