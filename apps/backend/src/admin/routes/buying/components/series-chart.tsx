import type { WeekPoint } from "../forecast-api"

// Weekly units as bars; weeks with out-of-stock days are drawn hatched-light
// (their zeros are censored, not "nobody wanted it").
export const SeriesChart = ({ series, height = 56 }: { series: WeekPoint[]; height?: number }) => {
  if (!series.length) return null
  const max = Math.max(1, ...series.map((p) => p.units))
  const barW = 8
  const gap = 3
  const width = series.length * (barW + gap)
  const outDays = (p: WeekPoint) => Math.max(0, (p.days ?? 7) - p.in_stock_days)
  const label = series.map((p) => `${p.week_start}: ${p.units}${outDays(p) ? ` (${outDays(p)} days out of stock)` : ""}`).join("; ")
  return (
    <svg
      role="img"
      aria-label={`Weekly units sold, oldest first. ${label}`}
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      preserveAspectRatio="none"
      className="text-ui-fg-interactive"
    >
      {series.map((p, i) => {
        const h = p.units > 0 ? Math.max(2, (p.units / max) * (height - 4)) : 1
        const out = outDays(p) > 0
        return (
          <g key={p.week_start}>
            {out && <rect x={i * (barW + gap)} y={0} width={barW} height={height} fill="currentColor" opacity={0.08} />}
            <rect x={i * (barW + gap)} y={height - h} width={barW} height={h} rx={1.5} fill="currentColor" opacity={p.units > 0 ? 0.9 : 0.25}>
              <title>{`Week of ${p.week_start}: ${p.units} sold${out ? `, ${outDays(p)} days out of stock` : ""}`}</title>
            </rect>
          </g>
        )
      })}
    </svg>
  )
}
