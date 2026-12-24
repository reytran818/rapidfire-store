import { money } from "../../lib/inventory-api"

// Revenue per day as bars. Accessible text lists every day.
export const RevenueChart = ({ days, height = 96 }: { days: { day: string; orders: number; revenue_cents: number }[]; height?: number }) => {
  if (!days.length) return null
  const max = Math.max(1, ...days.map((d) => d.revenue_cents))
  const barW = 10
  const gap = 3
  const width = days.length * (barW + gap)
  return (
    <svg
      role="img"
      aria-label={`Revenue per day, oldest first. ${days.map((d) => `${d.day}: ${money(d.revenue_cents)} from ${d.orders} orders`).join("; ")}`}
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      preserveAspectRatio="none"
      className="text-ui-fg-interactive"
    >
      {days.map((d, i) => {
        const h = d.revenue_cents > 0 ? Math.max(2, (d.revenue_cents / max) * (height - 4)) : 1
        return (
          <rect key={d.day} x={i * (barW + gap)} y={height - h} width={barW} height={h} rx={1.5} fill="currentColor" opacity={d.revenue_cents > 0 ? 0.9 : 0.25}>
            <title>{`${d.day}: ${money(d.revenue_cents)} (${d.orders} orders)`}</title>
          </rect>
        )
      })}
    </svg>
  )
}
