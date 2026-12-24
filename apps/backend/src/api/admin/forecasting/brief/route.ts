import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { latestBrief } from "../../../../lib/forecasting/brief"
import { runWeeklyBrief } from "../../../../lib/forecasting/brief-run"
import { forecastingService } from "../../../../lib/forecasting/store"
import { parseOrThrow } from "../helpers"

// GET /admin/forecasting/brief: the latest weekly buying brief (null before the first one).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.json({ brief: await latestBrief(forecastingService(req.scope)) })
}

const BodySchema = z.object({ send: z.boolean().default(false) }).strict()

// POST /admin/forecasting/brief { send? }
// Writes this week's brief now from the latest forecast (AI rewrite when
// enabled and its numbers check out). With send=true it is also emailed to
// STAFF_ALERT_EMAILS (once per week and recipient).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(BodySchema, req.body)
  const { brief, forecast_rebuilt } = await runWeeklyBrief(req.scope, { send: body.send })
  res.json({ brief, forecast_rebuilt })
}
