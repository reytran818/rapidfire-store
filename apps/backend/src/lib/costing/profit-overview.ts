import { buildProfit, groupProfitLines, type ProfitGroup, type ProfitLine, type ProfitOrder } from "./profit"

// Pure views over the existing profit maths for the admin Dashboard. Every number is buildProfit / groupProfitLines run
// on a subset or a re-keyed copy of the same lines; nothing here computes profit another way. Unknown cost never counts
// as zero cost.

export type DayProfit = { day: string; costed_sales_cents: number; gross_profit_cents: number; uncosted_orders: number }

/** Gross profit per day (or per bucket), buildProfit on each bucket's orders. Running costs are not spread by day. */
export function profitByBucket(
  orders: readonly (ProfitOrder & { day: string })[],
  buckets: readonly { key: string; from: string; to: string }[]
): DayProfit[] {
  return buckets.map((b) => {
    const inside = orders.filter((o) => o.day >= b.from && o.day <= b.to)
    const p = buildProfit(inside, { va_micro: 0, other_micro: 0 })
    return { day: b.key, costed_sales_cents: p.costed.sales_cents, gross_profit_cents: p.gross_profit_cents, uncosted_orders: p.uncosted.orders }
  })
}

/** Product-keyed profit lines re-keyed by brand or category (product key -> value), then grouped by groupProfitLines. */
export function groupLinesBy(
  lines: readonly ProfitLine[],
  valueOf: (productKey: string) => string | null,
  noneTitle: string,
  limit = Number.POSITIVE_INFINITY
): ProfitGroup[] {
  return groupProfitLines(
    lines.map((l) => {
      const value = valueOf(l.key)
      return { ...l, key: value ?? "none", title: value ?? noneTitle }
    }),
    limit
  )
}

/** Products with sales whose cost is not (fully) known in the range. */
export function incompleteProducts(groups: readonly ProfitGroup[]): number {
  return groups.filter((g) => g.unknown_units > 0 && g.units > 0).length
}

export type MarginLists = { best: ProfitGroup[]; worst: ProfitGroup[]; losing: ProfitGroup[] }

/**
 * Best and worst margin among products with known-cost sales, and products losing money (profit below zero on their
 * known-cost sales). A product with no known-cost sales is never ranked (its margin is unknown, not 0%).
 */
export function marginLists(groups: readonly ProfitGroup[], limit = 5): MarginLists {
  const ranked = groups.filter((g) => g.known_revenue_cents > 0 && g.margin_percent !== null)
  const byMargin = (a: ProfitGroup, b: ProfitGroup) => (b.margin_percent ?? 0) - (a.margin_percent ?? 0) || b.known_revenue_cents - a.known_revenue_cents || a.title.localeCompare(b.title)
  const best = [...ranked].sort(byMargin).slice(0, limit)
  // A product is never in both lists: with few costed products the worst list is shorter (or empty).
  const worst = [...ranked].sort((a, b) => byMargin(b, a)).filter((g) => !best.includes(g)).slice(0, limit)
  const losing = groups.filter((g) => g.profit_cents < 0).sort((a, b) => a.profit_cents - b.profit_cents || a.title.localeCompare(b.title)).slice(0, limit)
  return { best, worst, losing }
}

export type ProfitRanking = { ranked: ProfitGroup[]; cost_unknown: ProfitGroup[] }

/**
 * Profit ranking over groupProfitLines. A group with NO known-cost line has an unknown profit (never $0), so it is kept
 * out of the ranking before the limit and listed apart as "cost unknown" (largest sales first). A group with any known
 * cost line is ranked on its known part, so a known-cost, fully refunded loss stays ranked.
 */
export function profitRanking(lines: readonly ProfitLine[], limit = 8): ProfitRanking {
  const known = new Set(lines.filter((l) => l.cost_micro !== null).map((l) => l.key))
  const groups = groupProfitLines(lines, Number.POSITIVE_INFINITY)
  return {
    ranked: groups.filter((g) => known.has(g.key)).slice(0, limit),
    cost_unknown: groups
      .filter((g) => !known.has(g.key))
      .sort((a, b) => b.revenue_cents - a.revenue_cents || a.title.localeCompare(b.title))
      .slice(0, limit),
  }
}

/** profitRanking over lines re-keyed by brand or category (see groupLinesBy). */
export function profitRankingBy(lines: readonly ProfitLine[], valueOf: (productKey: string) => string | null, noneTitle: string, limit = 8): ProfitRanking {
  return profitRanking(
    lines.map((l) => {
      const value = valueOf(l.key)
      return { ...l, key: value ?? "none", title: value ?? noneTitle }
    }),
    limit
  )
}
