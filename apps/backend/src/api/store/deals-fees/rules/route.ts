import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { loadDealsFeesSettings } from "../../../../lib/pricing-rules/settings-store"

// GET /store/deals-fees/rules: which price rules are ON, for the checkout to show ("5% off with crypto").
// Display only: the server prices the cart itself and re-checks it at completion. Off rules are null.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const s = await loadDealsFeesSettings(req.scope)
  res.json({
    rules: {
      crypto_discount_percent: s.crypto_discount_enabled && s.crypto_discount_percent > 0 ? s.crypto_discount_percent : null,
      cashapp_fee_percent: s.cashapp_fee_enabled && s.cashapp_fee_percent > 0 ? s.cashapp_fee_percent : null,
      first_order_free_shipping: s.first_order_free_shipping_enabled ? { min_subtotal_cents: s.first_order_min_subtotal_cents } : null,
    },
  })
}
