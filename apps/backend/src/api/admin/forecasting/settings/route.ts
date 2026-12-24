import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { DEFAULT_SETTINGS, SETTINGS_LIMITS } from "../../../../lib/forecasting/config"
import { SettingsPatchSchema } from "../../../../lib/forecasting/settings"
import { forecastingService, loadSettings, saveSettings } from "../../../../lib/forecasting/store"
import { actorId, parseOrThrow } from "../helpers"

// GET /admin/forecasting/settings
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const settings = await loadSettings(forecastingService(req.scope))
  res.json({ settings, defaults: DEFAULT_SETTINGS, limits: SETTINGS_LIMITS })
}

// POST /admin/forecasting/settings  { half_life_days?, target_coverage_days?, service_level?,
//   default_lead_time_days?, review_period_days?, default_low_stock_threshold?,
//   brands?: { [slug]: { lead_time_days?, pack_size?, supplier? } | null } }
// Takes effect at the next build (nightly, or POST /admin/forecasting/run).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const patch = parseOrThrow(SettingsPatchSchema, req.body)
  const settings = await saveSettings(forecastingService(req.scope), patch, actorId(req))
  res.json({ settings })
}
