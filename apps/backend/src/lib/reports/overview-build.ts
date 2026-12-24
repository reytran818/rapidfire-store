import { z } from "@medusajs/framework/zod"
import { loadProfitData } from "../costing/profit-report"
import { groupProfitLines, buildProfit } from "../costing/profit"
import { groupLinesBy, incompleteProducts, marginLists, profitByBucket, profitRanking, profitRankingBy } from "../costing/profit-overview"
import { dayKey } from "../forecasting/engine"
import { countStates } from "../inventory/low-stock/evaluate"
import { loadStockRows } from "../inventory/low-stock/run"
import { dbOf } from "../inventory/settle"
import { cachedOrderFacts, freshOrderFacts, loadTopLines } from "./facts"
import {
  bestSellersLowStock,
  bucketDays,
  compare,
  compareWhenComplete,
  conversion,
  groupTopRows,
  largeOrders,
  nameBrands,
  orderHeat,
  PERIODS,
  periodRange,
  previousRange,
  splitBy,
  type DayRange,
} from "./overview"
import { loadProductDimensions, loadShippingLabels, loadVisitorTotals } from "./overview-load"
import { loadBrandNames, type QueryLike } from "../recommendations/sources"
import { resolveRange, SalesQuerySchema } from "./range"
import { countedInRange, revenueMovements, summarize } from "./summarize"
import type { ReportParams, Summary } from "./types"

type Scope = { resolve<T = unknown>(key: string): T }

export const OverviewQuerySchema = SalesQuerySchema.extend({ period: z.enum(PERIODS).default("last_30_days") })
export type OverviewQuery = z.infer<typeof OverviewQuerySchema>

const units = (rows: { units: number }[]) => rows.reduce((s, r) => s + r.units, 0)

/** The Dashboard's period: preset ranges from today's LA day, a custom range clamped and ordered like the Sales report. */
export function overviewRange(q: Pick<OverviewQuery, "period" | "from" | "to">, now: number): DayRange {
  const today = dayKey(now)
  if (q.period === "custom") return resolveRange({ from: q.from, to: q.to }, now)
  return periodRange(q.period, today)
}

/**
 * Everything the Dashboard shows for one period, in one server pass, over the SAME counted orders and summarize() as the
 * Sales report. Profit, cost and margin are added only when `seesCost` (costs.view); running costs and net profit only
 * with `seesPay` (costs.pay_view), the profit route's rule, and net only when every order's cost is known.
 */
export async function buildOverview(scope: Scope, q: OverviewQuery, access: { seesCost: boolean; seesPay: boolean }, now: number = Date.now()) {
  const db = dbOf(scope)
  const range = overviewRange(q, now)
  const prev = previousRange(range)
  const base = { include_legacy: q.include_legacy, exclude_testers: q.exclude_testers, basis: q.basis }
  const params: ReportParams = { ...range, ...base }
  const prevParams: ReportParams = { ...prev, ...base }
  const facts = await (q.fresh ? freshOrderFacts(scope, now) : cachedOrderFacts(scope, now))

  const summary: Summary = summarize(facts, params)
  const before: Summary = summarize(facts, prevParams)
  const counted = countedInRange(facts, params)
  const countedBefore = countedInRange(facts, prevParams)
  // Delivery split: summarize()'s own per-order revenue (cash basis: captures and refunds dated in the range).
  const movements = revenueMovements(facts, params)

  const [top, topBefore, stock, shipping, visitors, visitorsBefore] = await Promise.all([
    loadTopLines(db, counted.map((f) => f.id), Number.POSITIVE_INFINITY),
    loadTopLines(db, countedBefore.map((f) => f.id), Number.POSITIVE_INFINITY),
    loadStockRows(scope),
    loadShippingLabels(db, movements.map((m) => m.fact.id)),
    loadVisitorTotals(db, range.from, range.to),
    loadVisitorTotals(db, prev.from, prev.to),
  ])
  const [rawDims, brandNames] = await Promise.all([
    loadProductDimensions(db, top.products.map((p) => p.key)),
    // Display names only; a failed read falls back to tidied slugs, never to an error on the dashboard.
    loadBrandNames(scope.resolve<QueryLike>("query")).catch(() => ({}) as Record<string, string>),
  ])
  const dims = nameBrands(rawDims, brandNames)
  const series = bucketDays(summary.days)

  const kpis = {
    revenue: compare(summary.counted.revenue_cents, before.counted.revenue_cents),
    orders: compare(summary.counted.orders, before.counted.orders),
    aov: compare(summary.counted.aov_cents, before.counted.aov_cents),
    units: compare(units(top.products), units(topBefore.products)),
    refunds: compare(summary.refunds.cents, before.refunds.cents),
    new_customers: compare(summary.customers.new_orders, before.customers.new_orders),
    returning_customers: compare(summary.customers.repeat_orders, before.customers.repeat_orders),
  }

  const sales = {
    as_of: new Date(now).toISOString(),
    timezone: "America/Los_Angeles",
    period: q.period,
    range,
    previous_range: prev,
    options: summary.options,
    kpis,
    summary,
    series,
    heat: orderHeat(counted),
    top_products: top.products.slice(0, 8),
    top_brands: groupTopRows(top.products, dims, "brand"),
    top_categories: groupTopRows(top.products, dims, "category"),
    methods: summary.methods,
    delivery: splitBy(movements, shipping),
    conversion: {
      visitors: visitors.visitors,
      buyers: visitors.buyers,
      percent: conversion(visitors.visitors, visitors.buyers),
      previous_percent: conversion(visitorsBefore.visitors, visitorsBefore.buyers),
    },
    large_orders: largeOrders(counted),
    low_stock: { ...countStates(stock.rows), default_threshold: stock.default_threshold },
    best_sellers_low_stock: bestSellersLowStock(top.products, stock.rows),
  }
  if (!access.seesCost) return sales

  // Profit is placement-basis only (the Sales report's rule): on cash basis the panel says so instead of a number.
  if (q.basis === "cash") return { ...sales, profit: { available: false as const, reason: "placed_basis_only" as const } }

  const placed: ReportParams = { ...params, basis: "placed" }
  const [data, dataBefore] = await Promise.all([loadProfitData(scope, placed), loadProfitData(scope, { ...prevParams, basis: "placed" })])
  const report = buildProfit(data.orders, data.running)
  const reportBefore = buildProfit(dataBefore.orders, dataBefore.running)
  const products = groupProfitLines(data.product_lines, Number.POSITIVE_INFINITY)
  const brandOf = (key: string) => dims.get(key)?.brand ?? null
  const categoryOf = (key: string) => dims.get(key)?.category ?? null
  const categories = groupLinesBy(data.product_lines, categoryOf, "No category")
  const productRank = profitRanking(data.product_lines, 8)
  const brandRank = profitRankingBy(data.product_lines, brandOf, "No brand", 8)
  const categoryRank = profitRankingBy(data.product_lines, categoryOf, "No category", 8)
  // Net profit is unknown (not zero) for a period with missing cost: never compare against it.
  const netCompared = compareWhenComplete(report.net_profit_cents, reportBefore.net_profit_cents, reportBefore.complete)
  // Gross profit follows the same rule: the previous period's gross profit covers only its costed orders, so a
  // comparison against an incomplete period would compare different sets of sales.
  const grossCompared = compareWhenComplete(report.gross_profit_cents, reportBefore.gross_profit_cents, reportBefore.complete)
  const netVisible = access.seesPay && report.complete
  const profitSeries = profitByBucket(data.orders, series.points)

  return {
    ...sales,
    profit: {
      available: true as const,
      gross_profit_cents: report.gross_profit_cents,
      /** null when the previous period's cost is incomplete (no comparison, see gross_comparison_omitted). */
      gross_profit: grossCompared.change,
      gross_comparison_omitted: grossCompared.omitted,
      gross_margin_percent: report.gross_margin_percent,
      previous_gross_margin_percent: grossCompared.change ? reportBefore.gross_margin_percent : null,
      costed: report.costed,
      uncosted: report.uncosted,
      cogs_cents: report.cogs_cents,
      delivery: report.delivery,
      complete: report.complete,
      incomplete: report.incomplete,
      incomplete_products: incompleteProducts(products),
      // Running costs and net profit: costs.pay_view only (a total over a chosen range can be differenced down to one
      // person's pay), and net only when every counted order's cost is known (never a guessed number).
      net: netVisible
        ? {
            visible: true as const,
            running_cents: report.running.total_cents,
            net_profit_cents: report.net_profit_cents,
            net_profit: netCompared.change,
            comparison_omitted: netCompared.omitted,
            net_margin_percent: report.net_margin_percent,
          }
        : { visible: false as const, reason: access.seesPay ? ("cost_incomplete" as const) : ("needs_pay_view" as const) },
      series: profitSeries,
      // Rankings hold only groups with known-cost sales; wholly unknown-cost groups are listed apart, never as $0.
      top_products: productRank.ranked,
      top_brands: brandRank.ranked,
      top_categories: categoryRank.ranked,
      cost_unknown: { products: productRank.cost_unknown, brands: brandRank.cost_unknown, categories: categoryRank.cost_unknown },
      margin_by_category: categories.filter((g) => g.known_revenue_cents > 0),
      lists: marginLists(products),
    },
  }
}
