import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { affiliateService } from "../../../../lib/affiliate/service"

// GET /store/affiliates/config: the few public program settings the storefront needs.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const s = await affiliateService(req.scope).getSettings()
  res.setHeader("Cache-Control", "private, no-store")
  res.json({
    enabled: s.program_enabled,
    accept_applications: s.program_enabled && s.accept_applications,
    allow_checkout_code: s.program_enabled && s.allow_checkout_code,
    window_days: s.attribution_window_days,
  })
}
