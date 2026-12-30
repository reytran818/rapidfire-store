import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { clearTipPools } from "../../../../lib/pricing-rules/cart-tip-read"
import { syncFirstOrderPromotion } from "../../../../lib/pricing-rules/first-order-promotion"
import { DEFAULT_DEALS_FEES_SETTINGS, MAX_PERCENT, MAX_THRESHOLD_CENTS } from "../../../../lib/pricing-rules/settings"
import { DEALS_MODULE } from "../../../../modules/deals"
import type DealsModuleService from "../../../../modules/deals/service"

const Cap = z.object({
  code: z.string().trim().min(1).max(60),
  max_discount_cents: z.number().int().min(0).max(MAX_THRESHOLD_CENTS),
})

const Body = z
  .object({
    first_order_free_shipping_enabled: z.boolean().optional(),
    first_order_min_subtotal_cents: z.number().int().min(0).max(MAX_THRESHOLD_CENTS).optional(),
    crypto_discount_enabled: z.boolean().optional(),
    crypto_discount_percent: z.number().min(0).max(MAX_PERCENT).optional(),
    cashapp_fee_enabled: z.boolean().optional(),
    cashapp_fee_percent: z.number().min(0).max(MAX_PERCENT).optional(),
    promotion_caps_enabled: z.boolean().optional(),
    promotion_caps: z.array(Cap).max(50).optional(),
    deal_max_saving_percent: z.number().min(0).max(100).optional(),
  })
  .strict()

// GET /admin/deals-fees/settings: every rule and whether it is on (all OFF until the owner confirms).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const service = req.scope.resolve(DEALS_MODULE) as DealsModuleService
  res.json({ settings: await service.getSettings(), defaults: DEFAULT_DEALS_FEES_SETTINGS })
}

// POST /admin/deals-fees/settings: change any rule. Saving also makes the first-order free shipping
// promotion (a Medusa automatic promotion) match the setting. Carts already holding a payment-method
// line are re-checked at completion, so a changed rate cannot be charged at the old price.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  const service = req.scope.resolve(DEALS_MODULE) as DealsModuleService
  const settings = await service.saveSettings(body)
  const promotion = await syncFirstOrderPromotion(req.scope, settings)
  // The cart tip remembers for a few seconds whether an automatic promotion runs: ask again after a change here.
  clearTipPools()
  res.json({ settings, first_order_promotion: { id: promotion.id, status: promotion.status } })
}
