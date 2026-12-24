type DailyPoint = { day: string; visitors: number; sessions: number }

// Daily retained-event visitors, with the exact values in the adjacent table.
export const DailyChart = ({ daily, height = 120 }: { daily: DailyPoint[]; height?: number }) => {
  if (!daily.length) return null
  const max = Math.max(1, ...daily.map((d) => d.visitors))
  const barW = 10
  const gap = 3
  const width = daily.length * (barW + gap)
  return (
    <svg
      role="img"
      aria-label={`Daily visitors from ${daily[0].day} through ${daily[daily.length - 1].day}. Exact counts are in the table below.`}
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      preserveAspectRatio="none"
      className="text-ui-fg-interactive"
    >
      {daily.map((d, i) => {
        const total = d.visitors > 0 ? Math.max(2, (d.visitors / max) * (height - 4)) : 1
        const x = i * (barW + gap)
        return (
          <g key={d.day}>
            <rect
              x={x}
              y={height - total}
              width={barW}
              height={total}
              rx={1.5}
              fill="currentColor"
              opacity={d.visitors > 0 ? 0.9 : 0.2}
            />
            <title>{`${d.day}: ${d.visitors} visitors, ${d.sessions} sessions`}</title>
          </g>
        )
      })}
    </svg>
  )
}
