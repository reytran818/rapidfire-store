import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { listEmailLog } from "../../../../lib/email/log"

// GET /admin/email/log?status=&template=&order_id=&limit=&offset=
// Subject, template, status, time and provider message id per email. Recipients are masked; bodies are never
// returned (and are not stored). `order_id` lists the emails sent for one order (confirmation, payment, tracking...).
// Readable with `customers.view` (the support desk); retrying a failed email stays a write (`admin.write`).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = req.query as Record<string, string | undefined>
  const { rows, count } = await listEmailLog(req.scope, {
    status: q.status,
    template: q.template,
    order_id: typeof q.order_id === "string" ? q.order_id.trim() : undefined,
    limit: Number(q.limit) || 50,
    offset: Number(q.offset) || 0,
  })
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ emails: rows, count })
}
