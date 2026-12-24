import { z } from "@medusajs/framework/zod"
import { type Db, queryRows } from "../search/db"
import { newId } from "./ingest-id"
import { ipLookupKey } from "./ip-info"
import { cleanPath, VISITOR_KEY } from "./validate"

// Device location: the point a visitor shares by tapping "Use my location" in the delivery address sheet.
// The browser NEVER asks for it on its own; this is stored only after that tap, as one `device_location`
// event on the visitor's session (time = when the browser fixed the point). Precise geolocation is sensitive
// personal information under California law (CPRA): it is erased with the visitor's other events and ages
// out with them (retention.ts). For analytics a visitor's latest device point OVERRIDES the IP location
// (effectiveLocation below and docs/analytics/schema.md).

const SESSION_ID = /^[A-Za-z0-9_-]{8,40}$/

export const LocationSchema = z.object({
  vid: z.string().max(64),
  sid: z.string().max(64).optional(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(100_000),
  path: z.string().max(400).optional(),
  // Age of the fix in ms (the browser's position timestamp), at most 10 minutes.
  t: z.number().int().min(0).max(600_000).optional(),
})

export type CleanLocation = {
  visitor_id: string
  session_id: string | null
  latitude: number
  longitude: number
  accuracy_m: number
  path: string | null
  offset_ms: number
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6

export function parseLocation(body: unknown): CleanLocation | null {
  const parsed = LocationSchema.safeParse(body)
  if (!parsed.success || !VISITOR_KEY.test(parsed.data.vid)) return null
  const d = parsed.data
  return {
    visitor_id: `vis_${d.vid}`,
    session_id: d.sid && SESSION_ID.test(d.sid) ? d.sid : null,
    latitude: round6(d.lat),
    longitude: round6(d.lon),
    accuracy_m: Math.round(d.accuracy),
    path: cleanPath(d.path),
    offset_ms: d.t ?? 0,
  }
}

/** Stores the point for an existing visitor only (the engine created the visitor with its first batch). */
export async function recordDeviceLocation(db: Db, loc: CleanLocation, ctx: { now: Date; ip: string | null }): Promise<boolean> {
  const rows = await queryRows(
    db,
    `insert into visitor_event (id, visitor_id, session_id, type, path, occurred_at, landing, latitude, longitude, accuracy_m, ip, ip_key, created_at, updated_at)
     select ?, v.id, ?, 'device_location', ?, ?, false, ?, ?, ?, ?, ?, now(), now()
     from visitor v where v.id = ? and v.deleted_at is null
     returning id`,
    [
      newId("vev"),
      loc.session_id,
      loc.path,
      new Date(ctx.now.getTime() - loc.offset_ms),
      loc.latitude,
      loc.longitude,
      loc.accuracy_m,
      ctx.ip,
      ipLookupKey(ctx.ip),
      loc.visitor_id,
    ]
  )
  return rows.length > 0
}

export type PointSource = "device" | "ip" | null
export type Located = { latitude: number | null; longitude: number | null; source: PointSource; accuracy_m: number | null }

/**
 * Where a visitor is, for analytics: their latest shared device point wins over the IP lookup; without either
 * the location is unknown. Mirrors the SQL view in docs/analytics/schema.md.
 */
export function effectiveLocation(
  device: { latitude: number | null; longitude: number | null; accuracy_m: number | null } | null | undefined,
  ip: { latitude: number | null; longitude: number | null } | null | undefined
): Located {
  if (device && device.latitude !== null && device.longitude !== null) {
    return { latitude: device.latitude, longitude: device.longitude, source: "device", accuracy_m: device.accuracy_m }
  }
  if (ip && ip.latitude !== null && ip.longitude !== null) {
    return { latitude: ip.latitude, longitude: ip.longitude, source: "ip", accuracy_m: null }
  }
  return { latitude: null, longitude: null, source: null, accuracy_m: null }
}
