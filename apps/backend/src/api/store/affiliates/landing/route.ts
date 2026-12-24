import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { findUsableCode } from "../../../../lib/affiliate/codes"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { affiliateService } from "../../../../lib/affiliate/service"

const Body = z
  .object({
    code: z.string().max(64),
    // The storefront sends true only for the first landing of a visitor on a day (its own cookie dedupes).
    count_click: z.boolean().optional(),
  })
  .strict()

// POST /store/affiliates/landing { code, count_click? }
// Validates a ?ref= code against the backend (active code, active affiliate, program on). A valid landing can count one
// click: a number per code per day, no IP, no visitor id. An invalid, paused or unknown code answers the same
// { valid: false } so a code's existence is not revealed. Nothing here changes a price.
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  const service = affiliateService(req.scope)
  const code = await findUsableCode(service, body.code)
  res.setHeader("Cache-Control", "private, no-store")
  if (!code) {
    res.json({ valid: false })
    return
  }
  if (body.count_click) {
    await service.recordClick({
      code_id: code.code_id,
      affiliate_id: code.affiliate_id,
      day: new Date().toISOString().slice(0, 10),
    })
  }
  const settings = await service.getSettings()
  res.json({ valid: true, code: code.code, window_days: settings.attribution_window_days })
}
