import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { clientIpOf } from "../../../../lib/client-ip"
import { assertIngestionAllowed } from "../../../../lib/data-requests/erasure-state"
import { withDataWriteLock } from "../../../../lib/data-requests/writer-guard"
import { isBotUserAgent } from "../../../../lib/visitor-tracking/bots"
import { isTrackingEnabled } from "../../../../lib/visitor-tracking/config"
import { parseLocation, recordDeviceLocation } from "../../../../lib/visitor-tracking/device-location"
import { trackingFailureLine } from "../../../../lib/visitor-tracking/safe-log"
import { dbOf } from "../../../../lib/visitor-tracking/service-access"

// POST /store/visitor-events/location  { vid, sid?, lat, lon, accuracy, path?, t? }
// Sent only after the visitor taps "Use my location" (the storefront proxy /api/vt/location forwards it).
// Off (204) unless TRACKING_ENABLED=true; bots get the same 204. Stored only for a visitor that already
// exists. Rate limited in lib/visitor-tracking/routes.ts.
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store")
  if (!isTrackingEnabled() || isBotUserAgent(String(req.headers["user-agent"] ?? ""))) {
    res.status(204).end()
    return
  }
  const loc = parseLocation(req.body)
  if (!loc) {
    res.status(400).json({ type: "invalid_data", message: "Invalid location" })
    return
  }
  try {
    await assertIngestionAllowed(req.scope, { visitor_id: loc.visitor_id })
    const stored = await withDataWriteLock(req.scope, async () => {
      await assertIngestionAllowed(req.scope, { visitor_id: loc.visitor_id })
      return recordDeviceLocation(dbOf(req.scope), loc, { now: new Date(), ip: clientIpOf(req as never) })
    })
    res.status(202).json({ ok: stored })
  } catch (error) {
    // Never the message: Knex puts the bound address and coordinates into it (lib/visitor-tracking/safe-log.ts).
    console.error(trackingFailureLine("location", error))
    res.status(202).json({ ok: false })
  }
}
