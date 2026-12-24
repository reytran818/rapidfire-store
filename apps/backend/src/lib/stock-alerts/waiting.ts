import { lifecycleService } from "../email/preferences"
import { type ResolverContainer } from "../email/send"
import { isStockAlertLive } from "./rules"
import { listAllStockAlerts } from "./service"

// How many shoppers are waiting for a back-in-stock email: a demand signal for staff (Low stock, Buying, the
// lost-demand tile). Counts only; no address or customer id leaves this function.

export type WaitingCounts = {
  /** Live requests for the asked products (every product when no ids are given). */
  total: number
  /** Live requests across the whole store, whatever ids were asked. */
  store_total: number
  by_product: Record<string, number>
}

/** The whole table is read once per process per this long; every list, filter and page request shares it. */
export const WAITING_CACHE_MS = 30_000

type Aggregate = { at: number; byProduct: Record<string, number>; total: number }
// One entry for the process. Medusa creates a fresh request scope for every request, so a cache keyed on the container
// object would never hit across requests. The table is the same whichever scope asks.
let cache: Aggregate | null = null

export function resetWaitingCache() {
  cache = null
}

/** The server-side forecast summary with the live waiting count added to its lost demand. Null means unreadable: unchanged. */
export function summaryWithWaiting<T extends { lost_demand: object }>(summary: T, storeTotal: number | null): T {
  if (storeTotal === null) return summary
  return { ...summary, lost_demand: { ...summary.lost_demand, waiting_requests: storeTotal } }
}

async function aggregate(container: ResolverContainer, now: number): Promise<Aggregate> {
  const hit = cache
  if (hit && now >= hit.at && now - hit.at < WAITING_CACHE_MS) return hit
  const rows = await listAllStockAlerts(lifecycleService(container), { status: "active" })
  const fresh: Aggregate = { at: now, byProduct: {}, total: 0 }
  for (const row of rows) {
    if (!isStockAlertLive(row, now)) continue
    fresh.total += 1
    fresh.byProduct[row.product_id] = (fresh.byProduct[row.product_id] ?? 0) + 1
  }
  cache = fresh
  return fresh
}

export async function countWaiting(container: ResolverContainer, productIds?: string[], now: number = Date.now()): Promise<WaitingCounts> {
  const agg = await aggregate(container, now)
  if (!productIds) return { total: agg.total, store_total: agg.total, by_product: { ...agg.byProduct } }
  const by_product = Object.fromEntries(productIds.map((id) => [id, agg.byProduct[id] ?? 0]))
  return { total: Object.values(by_product).reduce((a, b) => a + b, 0), store_total: agg.total, by_product }
}
