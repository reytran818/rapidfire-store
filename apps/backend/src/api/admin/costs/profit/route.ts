import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { callerCan } from "../../../../lib/costing/access"
import { loadProfitReport } from "../../../../lib/costing/profit-report"
import { paramsFrom, SalesQuerySchema } from "../../../../lib/reports/range"
import { parseOrThrow } from "../../inventory-ops/helpers"

// GET /admin/costs/profit?from=&to=&include_legacy=&exclude_testers=
// Revenue, cost of goods, delivery costs, gross profit, running costs, net profit and margin for the range, on the same
// counted orders as the sales report. STAFF ONLY (costs.view: owner, manager, accountant). What each virtual assistant
// is paid is shown only with costs.pay_view (owner, accountant); the manager gets gross profit and no running-cost or net figure.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(SalesQuerySchema, req.query)
  const params = paramsFrom(q)
  const report = await loadProfitReport(req.scope, params)
  const seesPay = await callerCan(req, "costs.pay_view")
  res.setHeader("Cache-Control", "private, no-store")
  // Without costs.pay_view NO running-cost figure and nothing derived from it (net profit): any total over a range the
  // caller picks can be differenced down to one person's pay (a range where only that entry is active).
  const profit = seesPay ? report.profit : { ...report.profit, running: { va_cents: null, other_cents: null, total_cents: null }, net_profit_cents: null, net_margin_percent: null }
  res.json({
    range: { from: params.from, to: params.to },
    options: { include_legacy: params.include_legacy, exclude_testers: params.exclude_testers },
    ...report,
    profit,
    running_lines: seesPay ? report.running_lines : [],
    pay_visible: seesPay,
    timezone: "America/Los_Angeles",
  })
}
