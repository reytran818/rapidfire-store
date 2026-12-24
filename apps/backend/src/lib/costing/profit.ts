import { microToCents } from "./micro"
import type { OrderCost } from "./cogs"

// Profit for a date range. Sales whose cost is unknown are NEVER treated as zero cost: gross profit is computed on the
// orders whose goods cost is known, and the rest is reported as "sales with no cost entered". Imported history has no
// cost and always lands in that bucket.

export type ProfitOrder = {
  id: string
  /** Net revenue in cents: the sales-report revenue of the order after refunds. */
  revenue_cents: number
  legacy: boolean
  cost: OrderCost | null
  /** Shipping the customer paid (cents) and what delivery cost the store (cents, null = unknown). */
  shipping_charged_cents: number
  delivery_cost_cents: number | null
}

export type ProfitReport = {
  revenue_cents: number
  orders: number
  costed: { orders: number; sales_cents: number }
  uncosted: { orders: number; sales_cents: number; imported_orders: number }
  cogs_cents: number
  delivery: { cost_cents: number; unknown_orders: number; shipping_charged_cents: number; difference_cents: number }
  gross_profit_cents: number
  gross_margin_percent: number | null
  running: { va_cents: number; other_cents: number; total_cents: number }
  net_profit_cents: number
  net_margin_percent: number | null
  incomplete: string[]
  /** True only when every counted order is costed and has a delivery cost: then gross and net cover all revenue. */
  complete: boolean
}

const pct = (num: number, den: number) => (den > 0 ? Math.round((num * 1000) / den) / 10 : null)

export function buildProfit(
  orders: readonly ProfitOrder[],
  running: { va_micro: number; other_micro: number }
): ProfitReport {
  let revenue = 0
  let costedSales = 0
  let uncostedSales = 0
  let costedOrders = 0
  let uncostedOrders = 0
  let imported = 0
  let cogsMicro = 0
  let deliveryCost = 0
  let deliveryUnknown = 0
  let chargedAll = 0
  let chargedKnown = 0
  for (const o of orders) {
    revenue += o.revenue_cents
    chargedAll += o.shipping_charged_cents
    if (o.delivery_cost_cents === null) deliveryUnknown++
    if (o.cost && o.cost.known && !o.legacy) {
      costedOrders++
      costedSales += o.revenue_cents
      cogsMicro += o.cost.cost_micro
      if (o.delivery_cost_cents !== null) {
        deliveryCost += o.delivery_cost_cents
        chargedKnown += o.shipping_charged_cents
      }
    } else {
      uncostedOrders++
      uncostedSales += o.revenue_cents
      if (o.legacy) imported++
    }
  }
  const cogs = microToCents(cogsMicro)
  const gross = costedSales - cogs - deliveryCost
  const va = microToCents(running.va_micro)
  const other = microToCents(running.other_micro)
  const net = gross - va - other
  const incomplete: string[] = []
  if (uncostedOrders > 0) incomplete.push(`${uncostedOrders} order${uncostedOrders === 1 ? "" : "s"} (${imported} imported) have no cost entered`)
  if (deliveryUnknown > 0) incomplete.push(`${deliveryUnknown} order${deliveryUnknown === 1 ? "" : "s"} have no delivery cost`)
  return {
    revenue_cents: revenue,
    orders: orders.length,
    costed: { orders: costedOrders, sales_cents: costedSales },
    uncosted: { orders: uncostedOrders, sales_cents: uncostedSales, imported_orders: imported },
    cogs_cents: cogs,
    delivery: { cost_cents: deliveryCost, unknown_orders: deliveryUnknown, shipping_charged_cents: chargedAll, difference_cents: chargedKnown - deliveryCost },
    gross_profit_cents: gross,
    gross_margin_percent: pct(gross, costedSales),
    running: { va_cents: va, other_cents: other, total_cents: va + other },
    net_profit_cents: net,
    net_margin_percent: pct(net, costedSales),
    incomplete,
    complete: incomplete.length === 0,
  }
}

export type ProfitLine = {
  key: string
  title: string
  units: number
  /** Allocated net order revenue after discounts and refunds, including shipping and tax, cents. */
  revenue_cents: number
  /** Cost after returns, micro-cents; null = unknown. */
  cost_micro: number | null
}

export type ProfitGroup = {
  key: string
  title: string
  units: number
  revenue_cents: number
  /** Revenue of the lines whose cost is known, their cost and profit. Unknown lines are counted separately. */
  known_revenue_cents: number
  cogs_cents: number
  profit_cents: number
  margin_percent: number | null
  unknown_units: number
  unknown_revenue_cents: number
}

/** Profit by product or by supplier. Lines with unknown cost never contribute zero cost: they are reported apart. */
export function groupProfitLines(lines: readonly ProfitLine[], limit = 10): ProfitGroup[] {
  const groups = new Map<string, ProfitGroup & { cost_micro: number }>()
  for (const l of lines) {
    const g = groups.get(l.key) ?? { key: l.key, title: l.title, units: 0, revenue_cents: 0, known_revenue_cents: 0, cogs_cents: 0, profit_cents: 0, margin_percent: null, unknown_units: 0, unknown_revenue_cents: 0, cost_micro: 0 }
    g.units += l.units
    g.revenue_cents += l.revenue_cents
    if (l.cost_micro === null) {
      g.unknown_units += l.units
      g.unknown_revenue_cents += l.revenue_cents
    } else {
      g.known_revenue_cents += l.revenue_cents
      g.cost_micro += l.cost_micro
    }
    groups.set(l.key, g)
  }
  return [...groups.values()]
    .map(({ cost_micro, ...g }) => {
      const cogs = microToCents(cost_micro)
      const profit = g.known_revenue_cents - cogs
      return { ...g, cogs_cents: cogs, profit_cents: profit, margin_percent: pct(profit, g.known_revenue_cents) }
    })
    .sort((a, b) => b.profit_cents - a.profit_cents || b.revenue_cents - a.revenue_cents || a.title.localeCompare(b.title))
    .slice(0, limit)
}
