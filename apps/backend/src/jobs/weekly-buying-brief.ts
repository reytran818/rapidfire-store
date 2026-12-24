import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { briefNeedsAttempt, isBriefWindow, weekKey } from "../lib/forecasting/brief"
import { runWeeklyBrief } from "../lib/forecasting/brief-run"
import { forecastingService } from "../lib/forecasting/store"

// Weekly buying brief, Mondays 08:00 America/Los_Angeles. Cron runs in the
// server's time zone (the VPS is in Romania), so the job wakes hourly and acts
// only on Monday from 08:00 Los Angeles time, which also follows DST.
// The 08:00 wake-up is the first attempt. If it failed (no brief stored, or
// the email failed for a recipient), later hourly wake-ups the same Monday try
// again; once the brief is emailed they do nothing. The brief row is per week and
// the email key per week and recipient, so nobody gets it twice.
export default async function weeklyBuyingBriefJob(container: MedusaContainer, clock: unknown = Date.now()) {
  const now = typeof clock === "number" && Number.isFinite(clock) ? clock : Date.now()
  if (!isBriefWindow(now)) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const [existing] = await forecastingService(container).listForecastBriefs({ week_key: weekKey(now) }, { take: 1 })
    if (!briefNeedsAttempt(existing ?? null)) return
    const { brief, forecast_rebuilt } = await runWeeklyBrief(container, { now, send: true })
    logger.info(
      `[forecasting] weekly brief ${brief.week_key}: source=${brief.source} ai=${brief.ai?.status ?? "-"} ` +
        `forecast_rebuilt=${forecast_rebuilt} email sent=${brief.email?.sent ?? 0} skipped=${brief.email?.skipped ?? 0} failed=${brief.email?.failed ?? 0}`
    )
  } catch (error) {
    logger.error(`[forecasting] weekly brief failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "weekly-buying-brief",
  schedule: "5 * * * *",
}
