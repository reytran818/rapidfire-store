import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { loadAll, pageFromQuery } from "../../../lib/admin/paging"
import { reviewService } from "../../../lib/reviews/service"

const STATUSES = ["pending", "approved", "rejected"] as const

// GET /admin/reviews?status=pending|approved|rejected&q=&limit=&offset= (limit 25 by default, max 100)
// The moderation queue. Staff only (Medusa authenticates /admin/*). Flagged and reported reviews come first in the
// pending list. Includes the automatic screening result, the customer's original text when staff edited it, and the
// report count. Counts per status are returned for the tabs.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const service = reviewService(req.scope)
  const status = STATUSES.find((s) => s === req.query.status) ?? "pending"
  const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : ""
  const { limit, offset } = pageFromQuery(req.query as Record<string, unknown>, { defaultLimit: 25, maxLimit: 100 })

  // Every review is read (in batches) so the queue, its order and its counts cover the whole table.
  const counts = Object.fromEntries(
    await Promise.all(
      STATUSES.map(async (s) => [
        s,
        (await loadAll((skip, take) => service.listReviews({ status: s }, { select: ["id"], skip, take, order: { created_at: "DESC", id: "DESC" } }))).length,
      ])
    )
  )
  let rows = await loadAll((skip, take) => service.listReviews({ status }, { skip, take, order: { created_at: "DESC", id: "DESC" } }))
  if (q) {
    rows = rows.filter((r) => `${r.product_title ?? ""} ${r.body} ${r.title ?? ""} ${r.display_name}`.toLowerCase().includes(q))
  }
  const weight = (r: (typeof rows)[number]) => (r.report_count > 0 ? 2 : 0) + ((r.screening as { flagged?: boolean } | null)?.flagged ? 1 : 0)
  // Reported and flagged reviews first (in the published list too: a reported review needs a second look).
  if (status !== "rejected") rows = [...rows].sort((a, b) => weight(b) - weight(a))
  res.json({
    counts,
    count: rows.length,
    limit,
    offset,
    reviews: rows.slice(offset, offset + limit).map((r) => ({
      id: r.id,
      product_id: r.product_id,
      product_title: r.product_title,
      product_handle: r.product_handle,
      customer_id: r.customer_id,
      order_id: r.order_id,
      rating: r.rating,
      title: r.title,
      body: r.body,
      original_title: r.original_title,
      original_body: r.original_body,
      display_name: r.display_name,
      status: r.status,
      screening: r.screening,
      staff_note: r.staff_note,
      moderated_by: r.moderated_by,
      moderated_at: r.moderated_at,
      report_count: r.report_count,
      created_at: r.created_at,
    })),
  })
}
