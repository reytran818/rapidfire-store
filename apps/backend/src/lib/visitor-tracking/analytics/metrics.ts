export const FUNNEL_STAGES = [
  "view_item",
  "add_to_cart",
  "begin_checkout",
  "add_shipping_info",
  "add_payment_info",
  "purchase",
] as const
export const ratio = (n: number, d: number) => (d > 0 ? (n / d) * 100 : null)
export const percentChange = (n: number, previous: number) => (previous > 0 ? ((n - previous) / previous) * 100 : null)

export function funnelRows(counts: number[]) {
  return FUNNEL_STAGES.map((stage, i) => ({
    stage,
    visitors: counts[i] ?? 0,
    step_rate: i ? ratio(counts[i], counts[i - 1]) : null,
    overall_rate: ratio(counts[i], counts[0]),
    drop_off: i ? counts[i - 1] - counts[i] : null,
  }))
}

export function summarizeMoney(rows: { currency: string; cents: string | number; orders: string | number }[]) {
  return rows.map((r) => ({
    currency: r.currency,
    orders: Number(r.orders),
    revenue: Number(r.cents) / 100,
    aov: Number(r.orders) > 0 ? Math.round(Number(r.cents) / Number(r.orders)) / 100 : null,
  }))
}
