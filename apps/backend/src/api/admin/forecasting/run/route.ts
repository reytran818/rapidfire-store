import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { ForecastBusyError, runForecast } from "../../../../lib/forecasting/run"
import { runView } from "../helpers"

let running: ReturnType<typeof runForecast> | null = null

// POST /admin/forecasting/run
// Rebuilds the forecast now (e.g. after changing settings). One build at a time
// per process here, and across processes through the build lock inside runForecast
// (waits up to 2 minutes for the nightly job's build).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  running ??= runForecast(req.scope, { trigger: "manual", waitSeconds: 120 }).finally(() => {
    running = null
  })
  try {
    const { run, result } = await running
    res.json({ run: runView(run), summary: result.summary })
  } catch (error) {
    if (error instanceof ForecastBusyError) {
      throw new MedusaError(MedusaError.Types.CONFLICT, "A forecast build is already running. Try again in a minute.")
    }
    throw error
  }
}
