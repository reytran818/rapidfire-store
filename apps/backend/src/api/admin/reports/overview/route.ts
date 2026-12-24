import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { callerCan } from "../../../../lib/costing/access"
import { buildOverview, OverviewQuerySchema } from "../../../../lib/reports/overview-build"
import { parseOrThrow } from "../../inventory-ops/helpers"

// GET /admin/reports/overview?period=today|last_7_days|last_30_days|this_month|last_month|custom&from=&to=
//   &include_legacy=&exclude_testers=&basis=placed|cash&fresh=1
// The Dashboard in one request: KPIs against the previous period of the same length, the revenue series, an orders heat
// strip, top products/brands/categories, payment and delivery split, visitor conversion, large orders and best sellers
// running low. reports.view. Profit, cost and margin only with costs.view (owner, manager, accountant); running costs
// and net profit only with costs.pay_view. Read-only.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(OverviewQuerySchema, req.query)
  const seesCost = await callerCan(req, "costs.view")
  const seesPay = seesCost && (await callerCan(req, "costs.pay_view"))
  const body = await buildOverview(req.scope, q, { seesCost, seesPay })
  res.setHeader("Cache-Control", "private, no-store")
  res.json(body)
}
