import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { annotateAudit } from "../../../../lib/staff/gate"
import { comparisonSettings } from "../../../../lib/pricing-rules/compare-sizes"
import { DEALS_MODULE } from "../../../../modules/deals"
import type DealsModuleService from "../../../../modules/deals/service"
import { saveSizeComparisonWorkflow } from "../../../../workflows/save-size-comparison"

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const service = req.scope.resolve<DealsModuleService>(DEALS_MODULE)
  res.json(await service.getSizeComparison())
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const input = parseOrThrow(comparisonSettings, req.body)
  const { result } = await saveSizeComparisonWorkflow(req.scope).run({ input })
  annotateAudit(res, {
    summary: `Compare sizes ${result.enabled ? "on" : "off"}, minimum saving $${(result.minimum_cents / 100).toFixed(2)}`,
    changes: { enabled: result.enabled, minimum_cents: result.minimum_cents },
  })
  res.json(result)
}
