import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { dayKey } from "../lib/forecasting/engine"
import { ForecastBusyError, runForecast } from "../lib/forecasting/run"
import { isBuildWindow } from "../lib/forecasting/schedule"
import { forecastingService, latestRun } from "../lib/forecasting/store"

// Nightly restock forecast: records today's warehouse stock per inventory item,
// rebuilds the per-item forecast from paid orders, and stores it as a run that
// the admin "Buying" page reads. Reads Medusa only; logs counts only.
//
// Cron runs in the SERVER's time zone (the VPS is in Romania), so the job wakes
// every 15 minutes and acts only from 04:30 America/Los_Angeles (DST-safe, same
// approach as the weekly brief). It builds once per Los Angeles day: a wake-up
// that finds tonight's nightly run already stored does nothing, and a failed
// build is retried by the next wake-up until 04:59. 04:30 is after Sunday's
// orders are complete, so Monday's 08:00 brief includes Sunday.
export default async function buildForecastJob(container: MedusaContainer, clock: unknown = Date.now()) {
  const now = typeof clock === "number" && Number.isFinite(clock) ? clock : Date.now()
  if (!isBuildWindow(now)) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const last = await latestRun(forecastingService(container))
    if (last && last.trigger === "nightly" && dayKey(new Date(last.built_at).getTime()) === dayKey(now)) return
    const { run, result, stock_rows_written } = await runForecast(container, { trigger: "nightly", now })
    const s = result.summary
    logger.info(
      `[forecasting] run ${run.id} in ${run.duration_ms} ms: ${s.items} items, ${s.needs_reorder} to reorder, ` +
        `${s.stockout_risk_7d} at stock-out risk, ${s.slow_movers} slow, ${s.dead_stock} dead, ` +
        `confidence ${s.confidence.high}/${s.confidence.medium}/${s.confidence.low} (high/medium/low), ` +
        `${stock_rows_written} stock rows written`
    )
  } catch (error) {
    if (error instanceof ForecastBusyError) {
      logger.info("[forecasting] another forecast build is running; the next wake-up will check again")
      return
    }
    logger.error(`[forecasting] forecast build failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "build-forecast",
  // Every 15 minutes in server time; the job itself acts at 04:30 America/Los_Angeles.
  schedule: "*/15 * * * *",
}
