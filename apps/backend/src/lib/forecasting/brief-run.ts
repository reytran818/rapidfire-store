import { composeBrief, emailBrief, type BriefRow, saveBrief } from "./brief"
import { countWaiting, summaryWithWaiting } from "../stock-alerts/waiting"
import { runForecast } from "./run"
import { forecastingService, type ForecastingService, latestRun, runItems } from "./store"
import type { BriefClient } from "./brief"

type Scope = { resolve<T = unknown>(key: string): T }

/** A forecast older than this is rebuilt before the brief is written. */
export const BRIEF_MAX_FORECAST_AGE_MS = 36 * 3_600_000

/**
 * Builds (or rebuilds) this week's brief from the latest forecast, stores it,
 * and emails it when `send` is set and this week's brief was not emailed yet
 * (`force` sends again; the email helper's idempotency key still stops
 * duplicates per week and recipient).
 */
export async function runWeeklyBrief(
  scope: Scope,
  options: {
    now?: number
    send?: boolean
    force?: boolean
    service?: ForecastingService
    ai?: { aiEnabled?: boolean; client?: BriefClient; model?: string }
  } = {}
): Promise<{ brief: BriefRow; forecast_rebuilt: boolean }> {
  const now = options.now ?? Date.now()
  const service = options.service ?? forecastingService(scope)
  let run = await latestRun(service)
  let rebuilt = false
  if (!run || now - new Date(run.built_at).getTime() > BRIEF_MAX_FORECAST_AGE_MS) {
    run = (await runForecast(scope, { trigger: "brief", now, service, waitSeconds: 120 })).run
    rebuilt = true
  }
  const items = await runItems(service, run)
  // Back-in-stock requests are lost demand the brief should state; a failed read leaves the brief as it was.
  const waiting = await countWaiting(scope as never, [], now).catch(() => null)
  const result = await composeBrief(summaryWithWaiting(run.summary, waiting ? waiting.store_total : null), items, now, options.ai)
  let row = await saveBrief(service, result, run, now)
  // Not yet emailed this week, a send failed for some recipient, or there were
  // no recipients yet (STAFF_ALERT_EMAILS set later): (re)send. Recipients
  // that already got it are skipped by the email idempotency key.
  const done = !!row.email && row.email.failed === 0 && row.email.recipients > 0
  if (options.send && (!done || options.force)) {
    const counts = await emailBrief(scope, { week_key: row.week_key, text: row.text })
    row = (await service.updateForecastBriefs({
      id: row.id,
      email: { ...counts, at: new Date(now).toISOString() },
    })) as BriefRow
  }
  return { brief: row, forecast_rebuilt: rebuilt }
}
