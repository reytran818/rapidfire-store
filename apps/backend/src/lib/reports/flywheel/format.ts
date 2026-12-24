import type { Metric, Point } from "./metrics"

// Display helpers for the Flywheel page. Pure, no React.

export function formatValue(unit: Metric["unit"], value: number | null): string {
  if (value === null) return "-"
  switch (unit) {
    case "percent": {
      const p = value * 100
      return `${p >= 10 ? p.toFixed(0) : p.toFixed(1)}%`
    }
    case "cents":
      return (value / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })
    case "hours":
      return value < 1 ? `${Math.round(value * 60)} min` : `${value.toFixed(1)} h`
    default:
      return Math.round(value).toLocaleString("en-US")
  }
}

export const STATUS_TEXT: Record<Metric["status"], string> = {
  ok: "",
  no_data: "No data yet",
  tracking_off: "Tracking off",
  windows_off: "Windows off",
  not_recorded: "Not recorded",
}

/** This week and last week (the last two points), the rest is the trend. */
export function latestTwo(points: readonly Point[]): { current: Point | null; previous: Point | null } {
  return { current: points[points.length - 1] ?? null, previous: points[points.length - 2] ?? null }
}

/** SVG polyline points for a sparkline; null values break the line (returned as separate segments). */
export function sparkSegments(points: readonly Point[], width: number, height: number): string[] {
  const values = points.map((p) => p.value)
  const nums = values.filter((v): v is number => v !== null)
  if (nums.length === 0) return []
  const min = Math.min(...nums)
  const max = Math.max(...nums)
  const span = max - min || 1
  const step = points.length > 1 ? width / (points.length - 1) : 0
  const segments: string[] = []
  let current: string[] = []
  values.forEach((v, i) => {
    if (v === null) {
      if (current.length) segments.push(current.join(" "))
      current = []
      return
    }
    const x = points.length > 1 ? i * step : width / 2
    const y = max === min ? height / 2 : height - ((v - min) / span) * height
    current.push(`${x.toFixed(1)},${y.toFixed(1)}`)
  })
  if (current.length) segments.push(current.join(" "))
  return segments
}
