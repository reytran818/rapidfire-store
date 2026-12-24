import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { toRow, complianceService, MAX_DATES } from "../lib/compliance/store"
import { deliverComplianceReminder } from "../lib/compliance/reminder"
import { loadEmailRuntimeConfig } from "../lib/email/config"
import { isBriefWindow } from "../lib/forecasting/brief"

// Weekly deadline reminder, Mondays from 08:00 America/Los_Angeles. Cron is server time (the VPS is not in Los
// Angeles), so the job wakes hourly and acts only inside the Monday window (DST-safe). The email key carries the
// week and the recipient, so the hourly retries after a failed send never send twice. Safe with two processes for
// the same reason. Logs counts only.
export default async function weeklyComplianceReminderJob(container: MedusaContainer, clock: unknown = Date.now()) {
  const now = typeof clock === "number" && Number.isFinite(clock) ? clock : Date.now()
  if (!isBriefWindow(now)) return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { info(m: string): void; error(m: string): void }
  try {
    const rows = await complianceService(container).listComplianceDates({ done: false }, { take: MAX_DATES })
    const result = await deliverComplianceReminder(container, rows.map(toRow), loadEmailRuntimeConfig(), now)
    if (result.status === "sent") {
      logger.info(`[compliance] reminder: ${result.due} due; sent=${result.sent} skipped=${result.skipped} failed=${result.failed}`)
    }
  } catch (error) {
    logger.error(`[compliance] reminder failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "weekly-compliance-reminder",
  schedule: "10 * * * *",
}
