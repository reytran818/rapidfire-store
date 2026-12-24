import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { pageFromQuery } from "../../../../lib/admin/paging"
import { filterAwaiting, MAX_AWAITING_ROWS } from "../../../../lib/admin/cashapp-filter"
import { loadCashAppConfig } from "../../../../modules/cashapp-payment/lib/config"
import { callerCan } from "../../../../lib/costing/access"
import { listAwaitingCashApp, redactAdminEmail } from "../../../../modules/cashapp-payment/lib/views"

// GET /admin/cashapp/payments?limit=&offset=&q=&says_paid=1
// `q` matches the order number, reference, amount or the name the customer reported; `says_paid=1` keeps only orders the
// customer reported paying. `count` is the filtered total, `total` the unfiltered one, and `truncated` is true when more
// than MAX_AWAITING_ROWS are open (the oldest are kept).
//
// Cash App orders awaiting payment (placed, not captured, not canceled),
// oldest first: reference, amount, what the customer reported, age and when
// the auto-cancel will cancel it. One page (50 by default, max 200) plus the total count.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const config = loadCashAppConfig(process.env)
  const now = new Date()
  const { limit, offset } = pageFromQuery(req.query as Record<string, unknown>, { defaultLimit: 50, maxLimit: 200 })
  const open = await listAwaitingCashApp(req.scope, config, now)
  const truncated = open.length > MAX_AWAITING_ROWS
  const q = typeof req.query.q === "string" ? req.query.q.slice(0, 60) : null
  const says = req.query.says_paid === "1" || req.query.says_paid === "true"
  const all = filterAwaiting(truncated ? open.slice(0, MAX_AWAITING_ROWS) : open, { q, saysPaid: says })
  const canSeeEmail = await callerCan(req, "customers.export").catch(() => false)
  res.json({
    payments: all.slice(offset, offset + limit).map((p) => redactAdminEmail(p, canSeeEmail)),
    count: all.length,
    total: open.length,
    truncated,
    limit,
    offset,
    config: {
      cashtag: config.cashtag ?? null,
      auto_cancel_hours: config.autoCancelHours,
      reported_grace_hours: config.reportedGraceHours,
      problems: config.problems,
    },
  })
}
