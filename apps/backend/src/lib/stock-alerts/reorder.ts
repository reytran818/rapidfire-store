import { estimateReorderInterval, isReorderWindow } from "./rules"

// Which product, if any, a customer should be reminded to reorder now. Pure: the runner loads the orders and the
// catalog, this function decides. Only paid, not cancelled orders count (the forecasting and affiliate definition).

export type OrderFact = {
  status: string
  paid: boolean
  placedAtMs: number
  lines: Array<{ productId: string; variantId: string | null }>
}

export type ReorderCandidate = {
  productId: string
  /** The size the customer bought last (the one to show), or null when unknown. */
  variantId: string | null
  intervalDays: number
  dueAtMs: number
  lastOrderedAtMs: number
}

export function pickReorderCandidate(
  orders: OrderFact[],
  nowMs: number,
  isPublished: (productId: string) => boolean
): ReorderCandidate | null {
  type Bucket = { times: number[]; lastAt: number; lastVariant: string | null }
  const byProduct = new Map<string, Bucket>()
  const countable = orders
    .filter((o) => o.paid && o.status !== "canceled" && o.status !== "draft")
    .sort((a, b) => a.placedAtMs - b.placedAtMs)

  for (const order of countable) {
    const seen = new Set<string>()
    for (const line of order.lines) {
      if (seen.has(line.productId)) continue
      seen.add(line.productId)
      const bucket = byProduct.get(line.productId) ?? { times: [], lastAt: 0, lastVariant: null }
      bucket.times.push(order.placedAtMs)
      bucket.lastAt = order.placedAtMs
      bucket.lastVariant = line.variantId
      byProduct.set(line.productId, bucket)
    }
  }

  let best: ReorderCandidate | null = null
  for (const [productId, bucket] of byProduct) {
    if (!isPublished(productId)) continue
    const estimate = estimateReorderInterval(bucket.times)
    if (!estimate || !isReorderWindow(estimate.dueAtMs, nowMs)) continue
    if (!best || estimate.dueAtMs < best.dueAtMs) {
      best = {
        productId,
        variantId: bucket.lastVariant,
        intervalDays: estimate.intervalDays,
        dueAtMs: estimate.dueAtMs,
        lastOrderedAtMs: bucket.lastAt,
      }
    }
  }
  return best
}
