import { Button, Text } from "@medusajs/ui"
import { useState } from "react"
import states from "../../../../../lib/visitor-tracking/analytics/data/states.json"
import counties from "../../../../../lib/visitor-tracking/analytics/data/counties.json"
import type { AnalyticsReport } from "./analytics-api"
import { formatMoney, formatRate } from "./analytics-api"
import { ReportSection, ReportTable, selectClass } from "./report-overview"

type Bounds = { west: number; east: number; south: number; north: number }
const AREAS: Record<string, Bounds> = {
  "Contiguous US": { west: -126, east: -66, south: 24, north: 50 },
  Alaska: { west: -180, east: -129, south: 50, north: 72 },
  Hawaii: { west: -161, east: -154, south: 18, north: 23 },
  "Puerto Rico": { west: -68, east: -65, south: 17, north: 19 },
  World: { west: -180, east: 180, south: -75, north: 80 },
}
const polygon = (ring: number[][]) => ring.map(([lon, lat]) => `${lon * 10},${-lat * 13}`).join(" ")
// Static paths are computed once. Geometry is public geography, never a customer address.
const statePaths = states.map((s) => ({ name: s.name, paths: s.rings.map(polygon) }))
const countyPaths = counties.map((s) => ({
  name: s.name,
  paths: s.rings.map(polygon),
  lon: s.rings[0]?.[0]?.[0],
  lat: s.rings[0]?.[0]?.[1],
}))

export function OfflineMap({ data, title }: { data: NonNullable<AnalyticsReport["map"]>; title: string }) {
  const [bounds, setBounds] = useState<Bounds>(AREAS["Contiguous US"])
  const [area, setArea] = useState("Contiguous US")
  const [selected, setSelected] = useState<string | null>(null)
  const width = bounds.east - bounds.west,
    height = bounds.north - bounds.south
  const shown = data.bins.filter(
    (b) =>
      b.x / 10 >= bounds.west &&
      b.x / 10 <= bounds.east &&
      b.y / 10 >= bounds.south &&
      b.y / 10 <= bounds.north,
  )
  const maximum = Math.max(1, ...shown.map((b) => b.value))
  const zoom = (
    scale: number,
    lon = (bounds.west + bounds.east) / 2,
    lat = (bounds.south + bounds.north) / 2,
  ) => {
    const w = Math.min(360, Math.max(0.5, width * scale)),
      h = Math.min(155, Math.max(0.3, height * scale))
    const x = Math.min(180 - w / 2, Math.max(-180 + w / 2, lon)),
      y = Math.min(80 - h / 2, Math.max(-75 + h / 2, lat))
    setBounds({ west: x - w / 2, east: x + w / 2, south: y - h / 2, north: y + h / 2 })
  }
  const move = (x: number, y: number) =>
    zoom(
      1,
      (bounds.west + bounds.east) / 2 + (x * width) / 3,
      (bounds.south + bounds.north) / 2 + (y * height) / 3,
    )
  const sourceTotal =
    data.sources?.device != null && data.sources.ip != null ? data.sources.device + data.sources.ip : null
  return (
    <ReportSection
      title={title}
      note="Offline density map. Cells smaller than three are hidden on the server. Zoom changes the view, never the fixed 0.1-degree grid (about 11 km north/south). No street-level points are shown."
    >
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          Area
          <select
            className={selectClass}
            value={area}
            onChange={(e) => {
              setArea(e.target.value)
              setBounds(AREAS[e.target.value])
            }}
          >
            {Object.keys(AREAS).map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
        <Button variant="secondary" onClick={() => zoom(0.5)} disabled={width <= 0.5}>
          Zoom in
        </Button>
        <Button variant="secondary" onClick={() => zoom(2)}>
          Zoom out
        </Button>
        <Button variant="secondary" onClick={() => setBounds(AREAS[area])}>
          Reset view
        </Button>
        <Button variant="secondary" onClick={() => move(-1, 0)} aria-label="Pan west">
          West
        </Button>
        <Button variant="secondary" onClick={() => move(1, 0)} aria-label="Pan east">
          East
        </Button>
        <Button variant="secondary" onClick={() => move(0, 1)} aria-label="Pan north">
          North
        </Button>
        <Button variant="secondary" onClick={() => move(0, -1)} aria-label="Pan south">
          South
        </Button>
      </div>
      <div className="bg-ui-bg-subtle border-ui-border-base overflow-hidden rounded-lg border">
        <svg
          role="img"
          aria-label={`${title}: ${shown.length} released cells in this view. Use the table below for counts.`}
          viewBox={`${bounds.west * 10} ${-bounds.north * 13} ${width * 10} ${height * 13}`}
          className="h-[420px] w-full"
        >
          <g className="fill-ui-bg-base stroke-ui-border-strong" strokeWidth={0.6}>
            {statePaths.flatMap((s, i) =>
              s.paths.map((p, j) => (
                <polygon key={`${i}-${j}`} points={p} vectorEffect="non-scaling-stroke" />
              )),
            )}
          </g>
          {width < 15 && (
            <g className="fill-none stroke-ui-border-base" strokeWidth={0.4}>
              {countyPaths
                .filter(
                  (c) =>
                    c.lon >= bounds.west - 2 &&
                    c.lon <= bounds.east + 2 &&
                    c.lat >= bounds.south - 2 &&
                    c.lat <= bounds.north + 2,
                )
                .flatMap((c, i) =>
                  c.paths.map((p, j) => (
                    <polygon key={`${i}-${j}`} points={p} vectorEffect="non-scaling-stroke" />
                  )),
                )}
            </g>
          )}
          <g className="text-ui-fg-interactive">
            {shown.map((b) => (
              <rect
                key={`${b.x}:${b.y}`}
                x={b.x}
                y={-(b.y + 1) * 1.3}
                width={1}
                height={1.3}
                fill="currentColor"
                stroke="currentColor"
                strokeWidth={1.5}
                vectorEffect="non-scaling-stroke"
                opacity={0.35 + (0.65 * b.value) / maximum}
              >
                <title>
                  {b.count} in cell {b.x}:{b.y}
                  {data.weight === "revenue" ? `; ${formatMoney(b.value, data.currency)}` : ""}
                </title>
              </rect>
            ))}
          </g>
        </svg>
      </div>
      <Text size="small" className="text-ui-fg-subtle">
        Darker cells have more {data.weight === "revenue" ? `order value (${data.currency})` : "activity"}.{" "}
        {shown.length} released cells in view. Select a cell below to zoom to its area.
      </Text>
      {!data.bins.length && (
        <Text>
          No cells meet the privacy floor for these filters. This does not mean there were no visits or
          orders.
        </Text>
      )}
      {data.sources && (
        <Text size="small">
          Location sources in released cells:{" "}
          {sourceTotal == null
            ? "shares hidden for small counts"
            : sourceTotal === 0
              ? "no released locations"
              : `device ${formatRate((data.sources.device! / sourceTotal) * 100)} · IP ${formatRate((data.sources.ip! / sourceTotal) * 100)}`}
          . A shared device point overrides IP location, including one shared before the selected period. IP
          locations flagged as VPN, proxy, hosting, relay or Tor are excluded.
        </Text>
      )}
      <Text size="xsmall" className="text-ui-fg-subtle">
        Geography: US Census Bureau, 2024 boundaries; order ZIP points: 2020 ZCTA Gazetteer. Public domain.
        ZIP coverage is approximate and incomplete. International orders and unknown ZIPs remain unmapped.
      </Text>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        Zoom to cell
        <select
          className={selectClass}
          value={selected ?? ""}
          onChange={(e) => {
            const b = data.bins.find((b) => `${b.x}:${b.y}` === e.target.value)
            setSelected(e.target.value)
            if (b)
              setBounds({
                west: b.x / 10 - 0.3,
                east: b.x / 10 + 0.4,
                south: b.y / 10 - 0.2,
                north: b.y / 10 + 0.3,
              })
          }}
        >
          <option value="">Select a released cell</option>
          {data.bins.map((b) => (
            <option key={`${b.x}:${b.y}`} value={`${b.x}:${b.y}`}>
              {b.x}:{b.y} ({b.count})
            </option>
          ))}
        </select>
      </label>
      <div className="max-h-64 overflow-auto">
        <ReportTable
          headings={["Cell", "Count", data.weight === "revenue" ? "Order value" : "Weight"]}
          rows={shown.map((b) => [
            `${b.x}:${b.y}`,
            b.count,
            data.weight === "revenue" ? formatMoney(b.value, data.currency) : b.value,
          ])}
        />
      </div>
    </ReportSection>
  )
}
