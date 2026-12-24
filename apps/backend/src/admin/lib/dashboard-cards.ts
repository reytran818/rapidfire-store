// Which KPI cards the Dashboard shows, as plain data (unit tested). Profit cards appear only when the server sent a
// profit object (costs.view); without it the grid simply has fewer cards, never empty slots.
import { dollars, dollarsWhole, number, percent, type Change, type Overview } from "./dashboard-api"

export type KpiCard = {
  id: string
  label: string
  value: string
  /** Exact value for the title/tooltip when `value` is rounded. */
  exact?: string
  change?: Change
  higherIsBetter?: boolean
  detail?: string
  href?: string
  tone?: "default" | "profit" | "warning"
}

export function kpiCards(o: Overview): KpiCard[] {
  const k = o.kpis
  const s = o.summary
  const cards: KpiCard[] = [
    {
      id: "revenue",
      label: "Revenue",
      value: dollarsWhole(k.revenue.current),
      exact: dollars(k.revenue.current),
      change: k.revenue,
      detail: s.counted.refunded_cents ? `${dollars(s.counted.gross_cents)} before refunds` : "Paid orders, after refunds",
    },
    { id: "orders", label: "Paid orders", value: number(k.orders.current), change: k.orders },
    { id: "aov", label: "Average order", value: dollars(k.aov.current), change: k.aov },
    { id: "units", label: "Units sold", value: number(k.units.current), change: k.units },
  ]
  const p = o.profit
  if (p && p.available) {
    cards.push({
      id: "gross_profit",
      label: "Gross profit",
      value: dollarsWhole(p.gross_profit_cents),
      exact: dollars(p.gross_profit_cents),
      change: p.gross_profit ?? undefined,
      tone: "profit",
      detail:
        `${percent(p.gross_margin_percent)} margin on ${dollarsWhole(p.costed.sales_cents)} of sales with known cost` +
        (p.gross_comparison_omitted === "previous_cost_incomplete" ? ". No comparison: the previous period's cost is incomplete" : ""),
      href: p.complete ? undefined : "/product-costs",
    })
    if (p.net.visible) {
      cards.push({
        id: "net_profit",
        label: "Net profit",
        value: dollarsWhole(p.net.net_profit_cents),
        exact: dollars(p.net.net_profit_cents),
        change: p.net.net_profit ?? undefined,
        tone: "profit",
        detail:
          `${percent(p.net.net_margin_percent)} after ${dollarsWhole(p.net.running_cents)} running costs` +
          (p.net.comparison_omitted === "previous_cost_incomplete" ? ". No comparison: the previous period's cost is incomplete" : ""),
      })
    } else {
      cards.push({
        id: "net_profit",
        label: "Net profit",
        value: "Not shown",
        tone: "warning",
        detail:
          p.net.reason === "cost_incomplete"
            ? `Cost incomplete for ${p.incomplete_products} product${p.incomplete_products === 1 ? "" : "s"}`
            : "Running costs are visible to the owner and accountant only",
        href: p.net.reason === "cost_incomplete" ? "/product-costs" : undefined,
      })
    }
  }
  cards.push(
    { id: "new_customers", label: "New customers", value: number(k.new_customers.current), change: k.new_customers, detail: "First paid orders" },
    { id: "returning_customers", label: "Returning customers", value: number(k.returning_customers.current), change: k.returning_customers, detail: "Repeat paid orders" },
    {
      id: "refunds",
      label: "Refunds",
      value: dollars(k.refunds.current),
      change: k.refunds,
      higherIsBetter: false,
      detail: `${number(s.refunds.orders)} order${s.refunds.orders === 1 ? "" : "s"} refunded`,
    }
  )
  if (o.conversion.percent !== null) {
    cards.push({
      id: "conversion",
      label: "Visitor conversion",
      value: percent(o.conversion.percent),
      detail: `${number(o.conversion.buyers)} buyers of ${number(o.conversion.visitors)} visitors`,
    })
  }
  return cards
}

/** Wide-screen columns for `n` KPI cards: the first of 4, 3 or 5 that leaves no lone card on the last row. */
export function kpiColumns(n: number): 3 | 4 | 5 {
  for (const cols of [4, 3, 5] as const) if (n % cols === 0) return cols
  for (const cols of [4, 3, 5] as const) if (n % cols !== 1) return cols
  return 4
}
