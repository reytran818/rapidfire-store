import centroids from "./data/zip-centroids.json"

export const CELL_DEGREES = 0.1
export const PRIVACY_FLOOR = 3
export type Bin = { x: number; y: number; count: number; value: number }
export type Point = { id: string; lat: number; lon: number; source: "device" | "ip"; value?: number }

/** A fixed global grid. Zooming never changes membership or releases suppressed child cells. */
export function binPoints(points: Point[]): Bin[] {
  const bins = new Map<string, { x: number; y: number; subjects: Map<string, number> }>()
  for (const p of points) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || p.lat < -90 || p.lat > 90 || p.lon < -180 || p.lon >= 180)
      continue
    const x = Math.floor(p.lon * 10),
      y = Math.floor(p.lat * 10)
    const key = `${x}:${y}`
    const bin = bins.get(key) ?? { x, y, subjects: new Map() }
    bin.subjects.set(p.id, p.value ?? 1)
    bins.set(key, bin)
  }
  return [...bins.values()]
    .filter((b) => b.subjects.size >= PRIVACY_FLOOR)
    .map((b) => ({
      x: b.x,
      y: b.y,
      count: b.subjects.size,
      value: [...b.subjects.values()].reduce((a, v) => a + v, 0),
    }))
    .sort((a, b) => a.x - b.x || a.y - b.y)
}

/** Public-domain ZCTA representative points, rounded to 2 decimals at build time. No network fallback. */
export function zipPoint(zip: unknown, country: unknown): { lat: number; lon: number } | null {
  if (
    typeof zip !== "string" ||
    typeof country !== "string" ||
    country.toLowerCase() !== "us" ||
    !/^\d{5}(-\d{4})?$/.test(zip.trim())
  )
    return null
  const point = (centroids as Record<string, number[]>)[zip.trim().slice(0, 5)]
  return point ? { lat: point[0], lon: point[1] } : null
}

/** The database can join this static JSON without sending order ZIPs outside the process. */
export const ZIP_CELLS = JSON.stringify(
  Object.entries(centroids).map(([zip, p]) => ({ zip, x: Math.floor(p[1] * 10), y: Math.floor(p[0] * 10) }))
)
