import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { queryRows } from "../../../../lib/search/db"
import { dbOf } from "../../../../lib/visitor-tracking/service-access"

const TIMELINE_LIMIT = 300

// GET /admin/visitors/:id  one visitor and the timeline of its events (newest first, 300 at most).
// `customer_id` is the linked customer's id only; the admin page links to the customer page.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "private, no-store")
  const id = req.params.id
  if (!/^vis_[a-f0-9]{32}$/.test(id)) {
    res.status(404).json({ type: "not_found", message: "Visitor not found" })
    return
  }
  const db = dbOf(req.scope)
  const [visitor] = await queryRows(
    db,
    `select id, first_seen_at, last_seen_at, session_count, device_type, browser, os, fingerprint_id, country, region, city,
            customer_id, linked_at, first_utm_source, first_utm_medium, first_utm_campaign, first_utm_term, first_utm_content,
            first_referrer, first_landing_path, last_utm_source, last_utm_medium, last_utm_campaign, last_utm_term,
            last_utm_content, last_referrer, last_landing_path
     from visitor where id = ? and deleted_at is null`,
    [id]
  )
  if (!visitor) {
    res.status(404).json({ type: "not_found", message: "Visitor not found" })
    return
  }
  const [events, sameDevice] = await Promise.all([
    queryRows(
      db,
      `select id, type, path, occurred_at, session_id, landing, utm_source, utm_medium, utm_campaign, referrer_host,
              product_id, variant_id, order_id, quantity, value, currency_code, detail, country, city
       from visitor_event where visitor_id = ? and deleted_at is null order by occurred_at desc limit ${TIMELINE_LIMIT}`,
      [id]
    ),
    visitor.fingerprint_id
      ? queryRows(db, `select count(*) as n from visitor where fingerprint_id = ? and id <> ? and deleted_at is null`, [visitor.fingerprint_id, id])
      : Promise.resolve([{ n: 0 }]),
  ])

  const productIds = [...new Set(events.map((e) => e.product_id as string | null).filter((p): p is string => !!p))]
  const titles: Record<string, string> = {}
  if (productIds.length > 0) {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({ entity: "product", fields: ["id", "title"], filters: { id: productIds } })
    for (const p of data as { id: string; title: string }[]) {
      titles[p.id] = p.title
    }
  }
  res.json({
    visitor: { ...visitor, session_count: Number(visitor.session_count) },
    same_device_visitors: Number(sameDevice[0]?.n ?? 0),
    events: events.map((e) => ({ ...e, product_title: e.product_id ? (titles[e.product_id as string] ?? null) : null })),
    product_titles: titles,
  })
}
