import { Text } from "@medusajs/ui"
import { useId, useState } from "react"
import { barRect, dollars, dollarsShort, hourLabel, niceTicks, number, percent, revenueSub, WEEKDAYS, type ProfitGroup, type RevenueGroup, type SeriesPoint } from "../../lib/dashboard-api"

// Hand-rolled SVG charts (no chart library: the admin bundle stays small). Colours come from Medusa's theme tokens
// through currentColor, so light and dark both work. Every chart carries an accessible text equivalent.

const shortDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })

export type TrendPoint = SeriesPoint & { profit_cents?: number | null }

/** Revenue as bars and (when allowed) gross profit as a line, per day or week. */
export const TrendChart = ({ points, granularity, showProfit }: { points: TrendPoint[]; granularity: "day" | "week"; showProfit: boolean }) => {
  const [hover, setHover] = useState<number | null>(null)
  const titleId = useId()
  if (points.length === 0) return null
  const W = 720
  const H = 240
  const pad = { l: 52, r: 12, t: 12, b: 28 }
  const values = points.flatMap((p) => [p.revenue_cents, showProfit ? p.profit_cents ?? 0 : 0])
  const ticks = niceTicks(Math.max(1, ...values), Math.min(0, ...values))
  const top = ticks[ticks.length - 1]
  const bottom = ticks[0]
  const y = (v: number) => pad.t + ((top - v) / (top - bottom || 1)) * (H - pad.t - pad.b)
  const slot = (W - pad.l - pad.r) / points.length
  const barW = Math.max(2, Math.min(28, slot * 0.62))
  const x = (i: number) => pad.l + slot * i + slot / 2
  const labelEvery = Math.ceil(points.length / 8)
  const profitPath = showProfit
    ? points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.profit_cents ?? 0).toFixed(1)}`).join(" ")
    : ""
  const active = hover === null ? null : points[hover]
  const label = (p: TrendPoint) => (granularity === "day" ? shortDay(p.from) : `Week of ${shortDay(p.key)}`)

  return (
    <div className="overflow-x-auto rounded outline-none focus-visible:shadow-borders-focus" tabIndex={0} role="region" aria-label="Revenue chart (scrolls sideways on small screens)">
    <div className="relative min-w-[560px]">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-labelledby={titleId}
        onMouseLeave={() => setHover(null)}
      >
        <title id={titleId}>
          {`${granularity === "day" ? "Daily" : "Weekly"} revenue${showProfit ? " and gross profit" : ""}. ` +
            points.map((p) => `${label(p)}: revenue ${dollars(p.revenue_cents)}${showProfit && p.profit_cents != null ? `, gross profit ${dollars(p.profit_cents)}` : ""}`).join("; ")}
        </title>
        {ticks.map((t) => (
          <g key={t} className="text-ui-border-base">
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="currentColor" strokeDasharray={t === 0 ? undefined : "3 4"} />
            <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" className="fill-ui-fg-subtle" fontSize="11">
              {dollarsShort(t)}
            </text>
          </g>
        ))}
        {points.map((p, i) => {
          const bar = barRect(p.revenue_cents, y)
          return (
            <g key={p.key} onMouseEnter={() => setHover(i)}>
              <rect x={pad.l + slot * i} y={pad.t} width={slot} height={H - pad.t - pad.b} fill="transparent" />
              <rect
                x={x(i) - barW / 2}
                y={bar.y}
                width={barW}
                height={bar.height}
                rx={Math.min(3, barW / 3)}
                className={p.revenue_cents < 0 ? "fill-ui-tag-red-icon" : hover === i ? "fill-ui-fg-interactive-hover" : "fill-ui-fg-interactive"}
                opacity={hover === null || hover === i ? 0.9 : 0.55}
              />
              {i % labelEvery === 0 && (
                <text x={x(i)} y={H - 8} textAnchor="middle" className="fill-ui-fg-subtle" fontSize="11">
                  {granularity === "day" ? shortDay(p.from) : shortDay(p.key)}
                </text>
              )}
            </g>
          )
        })}
        {showProfit && (
          <g className="text-ui-tag-green-icon" pointerEvents="none">
            <path d={profitPath} fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
            {points.map((p, i) => (
              <circle key={p.key} cx={x(i)} cy={y(p.profit_cents ?? 0)} r={hover === i ? 4.5 : points.length > 40 ? 0 : 2.5} fill="currentColor" />
            ))}
          </g>
        )}
      </svg>
      {active && (
        <div
          className="bg-ui-bg-component shadow-elevation-tooltip pointer-events-none absolute top-2 rounded-lg px-3 py-2"
          style={{ left: `clamp(0px, calc(${((x(hover!) / W) * 100).toFixed(1)}% - 80px), calc(100% - 170px))` }}
          aria-hidden
        >
          <Text size="xsmall" weight="plus">{label(active)}</Text>
          <Text size="xsmall" className="tabular-nums">Revenue {dollars(active.revenue_cents)} · {number(active.orders)} orders</Text>
          {showProfit && active.profit_cents != null && <Text size="xsmall" className="tabular-nums">Gross profit {dollars(active.profit_cents)}</Text>}
        </div>
      )}
    </div>
    </div>
  )
}

/** Orders by weekday x hour (Los Angeles), darker = more orders. */
export const HeatStrip = ({ grid, max, byHour, byWeekday }: { grid: number[][]; max: number; byHour: number[]; byWeekday: number[] }) => {
  const total = byWeekday.reduce((s, n) => s + n, 0)
  const busiestHour = byHour.indexOf(Math.max(...byHour))
  const busiestDay = byWeekday.indexOf(Math.max(...byWeekday))
  const summary =
    total === 0
      ? "No paid orders in this period."
      : `${number(total)} paid orders. Busiest day ${WEEKDAYS[busiestDay]}, busiest hour ${hourLabel(busiestHour)} (Los Angeles time).`
  return (
    <div>
      <div className="overflow-x-auto rounded outline-none focus-visible:shadow-borders-focus" tabIndex={0} role="region" aria-label="Orders by weekday and hour (scrolls sideways)">
        <table className="w-full min-w-[520px] table-fixed border-separate" style={{ borderSpacing: 3 }} aria-label={`Orders by weekday and hour. ${summary}`}>
          <thead>
            <tr>
              <th className="w-10" />
              {Array.from({ length: 24 }, (_, h) => (
                <th key={h} scope="col" className="text-ui-fg-subtle txt-compact-xsmall font-normal">
                  {h % 3 === 0 ? hourLabel(h) : <span className="sr-only">{hourLabel(h)}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, d) => (
              <tr key={d}>
                <th scope="row" className="text-ui-fg-subtle txt-compact-xsmall pr-1 text-left font-normal">{WEEKDAYS[d]}</th>
                {row.map((n, h) => {
                  const level = max > 0 && n > 0 ? 0.18 + 0.82 * (n / max) : 0
                  return (
                    <td key={h} className="p-0" title={`${WEEKDAYS[d]} ${hourLabel(h)}: ${n} order${n === 1 ? "" : "s"}`}>
                      <div className="bg-ui-bg-subtle relative h-5 overflow-hidden rounded-[3px]">
                        {level > 0 && <div className="bg-ui-fg-interactive absolute inset-0" style={{ opacity: level }} />}
                        <span className="sr-only">{`${n}`}</span>
                      </div>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Text size="xsmall" className="text-ui-fg-subtle mt-2">{summary}</Text>
    </div>
  )
}

type BarRow = { key: string; title: string; value: number; display: string; sub?: string; negative?: boolean; href?: string }

/** Ranked horizontal bars (top products, brands, categories, payment split). */
export const BarList = ({ rows, empty }: { rows: BarRow[]; empty: string }) => {
  if (rows.length === 0) return <Text size="small" className="text-ui-fg-subtle py-6 text-center">{empty}</Text>
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value)))
  return (
    <ol className="flex flex-col gap-y-2.5">
      {rows.map((r, i) => (
        <li key={r.key} className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-3">
          <span className="text-ui-fg-muted txt-compact-xsmall tabular-nums">{i + 1}</span>
          <div className="min-w-0">
            <div className="flex items-baseline justify-between gap-x-2">
              <Text size="small" leading="compact" className="truncate" title={r.title}>{r.title}</Text>
            </div>
            <div className="bg-ui-bg-subtle mt-1 h-1.5 overflow-hidden rounded-full" aria-hidden>
              <div
                className={`h-full rounded-full ${r.negative ? "bg-ui-tag-red-icon" : "bg-ui-fg-interactive"}`}
                style={{ width: `${Math.max(2, (Math.abs(r.value) / max) * 100)}%` }}
              />
            </div>
          </div>
          <div className="text-right">
            <Text size="small" leading="compact" weight="plus" className={`tabular-nums ${r.negative ? "text-ui-fg-error" : ""}`}>{r.display}</Text>
            {r.sub && <Text size="xsmall" leading="compact" className="text-ui-fg-subtle tabular-nums">{r.sub}</Text>}
          </div>
        </li>
      ))}
    </ol>
  )
}

export const revenueRows = (groups: RevenueGroup[]): BarRow[] =>
  groups.map((g) => ({ key: g.key, title: g.title, value: g.revenue_cents, display: dollars(g.revenue_cents), sub: revenueSub(g) }))

export const profitRows = (groups: ProfitGroup[]): BarRow[] =>
  groups.map((g) => ({
    key: g.key,
    title: g.title,
    value: g.profit_cents,
    display: dollars(g.profit_cents),
    negative: g.profit_cents < 0,
    sub:
      g.known_revenue_cents > 0
        ? `${percent(g.margin_percent)} margin${g.unknown_units > 0 ? " · cost incomplete" : ""}`
        : "Cost known, no sales left after refunds",
  }))

/** One stacked bar for a split (payment methods, delivery), with a legend underneath. */
export const SplitBar = ({ rows, empty }: { rows: Array<{ key: string; label: string; orders: number; revenue_cents: number; share: number }>; empty: string }) => {
  if (rows.length === 0) return <Text size="small" className="text-ui-fg-subtle py-4">{empty}</Text>
  const tones = ["bg-ui-fg-interactive", "bg-ui-tag-green-icon", "bg-ui-tag-orange-icon", "bg-ui-tag-purple-icon", "bg-ui-tag-neutral-icon"]
  return (
    <div>
      <div className="flex h-2.5 overflow-hidden rounded-full" aria-hidden>
        {rows.map((r, i) => (
          <div key={r.key} className={tones[i % tones.length]} style={{ width: `${r.share * 100}%` }} />
        ))}
      </div>
      <ul className="mt-3 flex flex-col gap-y-1.5">
        {rows.map((r, i) => (
          <li key={r.key} className="flex items-center justify-between gap-x-3">
            <span className="flex min-w-0 items-center gap-x-2">
              <span className={`size-2.5 shrink-0 rounded-full ${tones[i % tones.length]}`} aria-hidden />
              <Text size="small" leading="compact" className="truncate">{r.label}</Text>
            </span>
            <Text size="small" leading="compact" className="text-ui-fg-subtle shrink-0 tabular-nums">
              {number(r.orders)} · {dollars(r.revenue_cents)} · {percent(r.share * 100)}
            </Text>
          </li>
        ))}
      </ul>
    </div>
  )
}
