import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { annotateAudit } from "../../../../lib/staff/gate"
import { TIP_CATEGORY_ALLOW_LIST, cartTipSettings } from "../../../../lib/pricing-rules/cart-tip-settings"
import { DEALS_MODULE } from "../../../../modules/deals"
import type DealsModuleService from "../../../../modules/deals/service"
import { saveCartTipWorkflow } from "../../../../workflows/save-cart-tip"

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const service = req.scope.resolve<DealsModuleService>(DEALS_MODULE)
  res.json({ ...(await service.getCartTip()), allowed_category_handles: TIP_CATEGORY_ALLOW_LIST })
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const input = parseOrThrow(cartTipSettings, req.body)
  const { result } = await saveCartTipWorkflow(req.scope).run({ input })
  annotateAudit(res, {
    summary: `Cart tip ${result.enabled ? "on" : "off"}, highest price $${(result.max_price_cents / 100).toFixed(2)}, ${result.excluded_product_handles.length} products and ${result.excluded_category_handles.length} categories never suggested`,
    changes: { enabled: result.enabled, max_price_cents: result.max_price_cents },
  })
  res.json(result)
}
