import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { affiliateService } from "../../../../lib/affiliate/service"

const Body = z
  .object({
    program_enabled: z.boolean().optional(),
    default_rate_percent: z.number().min(0).max(100).optional(),
    attribution_window_days: z.number().int().min(1).max(365).optional(),
    hold_days: z.number().int().min(0).max(365).optional(),
    allow_checkout_code: z.boolean().optional(),
    accept_applications: z.boolean().optional(),
  })
  .strict()

// GET /admin/affiliates/settings: the program defaults.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.json({ settings: await affiliateService(req.scope).getSettings() })
}

// POST /admin/affiliates/settings: change any default. Referrals already placed keep the rate they were placed with.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  res.json({ settings: await affiliateService(req.scope).saveSettings(body) })
}
