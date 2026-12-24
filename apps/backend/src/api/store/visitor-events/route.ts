import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { clientIpOf } from "../../../lib/client-ip"
import { assertIngestionAllowed } from "../../../lib/data-requests/erasure-state"
import { withDataWriteLock } from "../../../lib/data-requests/writer-guard"
import { isBotUserAgent } from "../../../lib/visitor-tracking/bots"
import { isTrackingEnabled, visitorHashSecret } from "../../../lib/visitor-tracking/config"
import { geoFromHeaders } from "../../../lib/visitor-tracking/geo"
import { hashIp, hashUserAgent } from "../../../lib/visitor-tracking/hash"
import { ingestBatch } from "../../../lib/visitor-tracking/ingest"
import { trackingFailureLine } from "../../../lib/visitor-tracking/safe-log"
import { dbOf, orderVerifier } from "../../../lib/visitor-tracking/service-access"
import { parseUserAgent } from "../../../lib/visitor-tracking/ua"
import { parseBatch } from "../../../lib/visitor-tracking/validate"

let warnedNoSecret = false

// POST /store/visitor-events  (batched tracking events; the storefront proxy at /api/vt forwards sendBeacon bodies here)
// Body: { v: 1, vid, sid?, fp?, attr?, events: [{ type, path, t?, eid?, landing?, product_id?, variant_id?, order_id?, quantity?, results? }] }
//
// Off (204, nothing read or stored) unless TRACKING_ENABLED=true. Bots are dropped by user agent with
// the same silent 204, so a scraper learns nothing. The user agent is stored only as a keyed hash. The raw
// IP (from the trusted proxy chain only, clientIpOf) is stored with each event (owner decision 2026-12-03)
// and queued for the background ipinfo lookup. Rate limits live in src/api/middlewares.ts. A customer id is
// never accepted here: linking is POST /store/visitor-events/link, from the auth token.
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store")
  if (!isTrackingEnabled()) {
    res.status(204).end()
    return
  }
  const userAgent = String(req.headers["user-agent"] ?? "")
  if (isBotUserAgent(userAgent)) {
    res.status(204).end()
    return
  }
  const secret = visitorHashSecret()
  if (!secret) {
    if (!warnedNoSecret) {
      warnedNoSecret = true
      console.error("[visitor-tracking] VISITOR_HASH_SECRET is not set (min 16 chars): events are not stored")
    }
    res.status(204).end()
    return
  }
  const parsed = parseBatch(req.body)
  if (!parsed.ok) {
    res.status(400).json({ type: "invalid_data", message: "Invalid tracking payload" })
    return
  }
  const now = new Date()
  try {
    // Cheap pre-checks and order verification run WITHOUT the global writer lock, so a slow beacon never
    // queues every other shopper behind one mutex.
    const check = async () => {
      await assertIngestionAllowed(req.scope, { visitor_id: parsed.batch.visitor_id })
      for (const event of parsed.batch.events) await assertIngestionAllowed(req.scope, event)
    }
    await check()
    const verify = orderVerifier(req.scope)
    const verified = new Map<string, Awaited<ReturnType<typeof verify>>>()
    for (const event of parsed.batch.events) {
      if (event.type === "purchase" && event.order_id && !verified.has(event.order_id)) {
        verified.set(event.order_id, await verify(event.order_id).catch(() => null))
      }
    }
    // The upsert is raw SQL with no module writer guard, and the store middleware takes no lock for a request
    // with no cart or customer. Take the writer boundary only around a cheap re-check of the erasure
    // tombstones and the upsert (no order lookups inside), as link.ts does, so an erasure cannot complete
    // between the check and the write. A beacon dropped while an erasure holds the lock is accepted (DECISIONS.md).
    const ip = clientIpOf(req as never)
    const result = await withDataWriteLock(req.scope, async () => {
      await check()
      return ingestBatch(dbOf(req.scope), parsed.batch, {
        now,
        ip,
        ip_hash: hashIp(secret, ip),
        ua_hash: hashUserAgent(secret, userAgent),
        geo: geoFromHeaders(req.headers),
        device: parseUserAgent(userAgent),
        verifyOrder: async (id) => verified.get(id) ?? null,
      })
    })
    res.status(202).json({ ok: true, stored: result.stored })
  } catch (error) {
    // Never the message: Knex puts the bound raw IP into it (lib/visitor-tracking/safe-log.ts).
    console.error(trackingFailureLine("ingest", error))
    // Tracking must never look broken to the shopper: the beacon ignores the answer anyway.
    res.status(202).json({ ok: false })
  }
}
