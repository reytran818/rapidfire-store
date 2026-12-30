import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { loyaltyService } from "../../../../lib/loyalty/service"
import { emitShopSettingsChanged } from "../../../../lib/shop-settings/revalidate"
import { normaliseTiers } from "../../../../modules/loyalty/lib/settings"

const Tier = z.object({ from_cents: z.number().int().min(0).max(100_000_000), rate_percent: z.number().min(0).max(100) }).strict()

const Body = z
  .object({
    program_enabled: z.boolean().optional(),
    earn_tiers: z.array(Tier).min(1).max(12).optional(),
    earn_multiplier_percent: z.number().int().min(0).max(500).optional(),
    hold_days: z.number().int().min(0).max(365).optional(),
    min_redeem_order_cents: z.number().int().min(0).max(10_000_000).optional(),
    max_redeem_percent: z.number().int().min(0).max(100).optional(),
    min_cash_due_cents: z.number().int().min(0).max(10_000_000).optional(),
  })
  .strict()

// GET /admin/loyalty/settings: the rewards programme settings (programme OFF until the owner confirms the defaults).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.json({ settings: await loyaltyService(req.scope).getSettings() })
}

// POST /admin/loyalty/settings: change any setting. Orders already earning keep the rate and release date they were
// given; switching the programme on starts earning from that moment (no retroactive credit).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  const service = loyaltyService(req.scope)
  if (body.earn_tiers && !normaliseTiers(body.earn_tiers)) {
    res.status(400).json({ type: "invalid_data", message: "Tiers must start at $0, have different starting amounts and rates from 0 to 100" })
    return
  }
  const settings = await service.saveSettings(body)
  // The shop's Help page shows its rewards answer only while the programme is on.
  if (body.program_enabled !== undefined) await emitShopSettingsChanged(req.scope, ["rewards.on"])
  res.json({ settings })
}
