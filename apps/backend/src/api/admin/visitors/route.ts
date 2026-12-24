import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { queryRows } from "../../../lib/search/db"
import { dbOf } from "../../../lib/visitor-tracking/service-access"

const PAGE = 25

function int(raw: unknown, fallback: number, min: number, max: number): number {
  const value = Array.isArray(raw) ? raw[0] : raw
  const n = typeof value === "string" ? Number.parseInt(value, 10) : NaN
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

// GET /admin/visitors?limit=&offset=&linked=1&customer_id=
// Recent visitors, newest first. IP and user-agent hashes are never returned.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  const limit = int(req.query.limit, PAGE, 1, 100)
  const offset = int(req.query.offset, 0, 0, 1_000_000)
  const conditions = ["v.deleted_at is null"]
  const bindings: unknown[] = []
  if (req.query.linked === "1" || req.query.linked === "true") {
    conditions.push("v.customer_id is not null")
  }
  if (typeof req.query.customer_id === "string" && /^[A-Za-z0-9_]{3,80}$/.test(req.query.customer_id)) {
    conditions.push("v.customer_id = ?")
    bindings.push(req.query.customer_id)
  }
  const where = conditions.join(" and ")
  const db = dbOf(req.scope)
  const [rows, [count]] = await Promise.all([
    queryRows(
      db,
      `select v.id, v.first_seen_at, v.last_seen_at, v.session_count, v.device_type, v.browser, v.os, v.country, v.region, v.city,
              v.customer_id, v.linked_at, v.first_utm_source, v.first_utm_campaign, v.first_referrer, v.last_utm_source, v.last_utm_campaign, v.last_referrer,
              (select count(*) from visitor_event e where e.visitor_id = v.id and e.deleted_at is null) as event_count
       from visitor v where ${where} order by v.last_seen_at desc limit ? offset ?`,
      [...bindings, limit, offset]
    ),
    queryRows(db, `select count(*) as n from visitor v where ${where}`, bindings),
  ])
  res.json({
    visitors: rows.map((r) => ({ ...r, session_count: Number(r.session_count), event_count: Number(r.event_count) })),
    count: Number(count?.n ?? 0),
    limit,
    offset,
  })
}
