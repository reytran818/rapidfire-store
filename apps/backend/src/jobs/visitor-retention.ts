import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { retentionDays } from "../lib/visitor-tracking/config"
import { runRetention } from "../lib/visitor-tracking/retention"
import { trackingFailureLine } from "../lib/visitor-tracking/safe-log"
import { dbOf } from "../lib/visitor-tracking/service-access"

// Nightly: writes each expired day's totals to visitor_daily_stat, then deletes visitor events (and visitors
// not seen since, and ipinfo rows nothing refers to any more) older than VISITOR_EVENT_RETENTION_DAYS (default 395, 13 months). Idempotent. Logs counts only.
// Runs whether or not TRACKING_ENABLED is on, so switching tracking off still ages the data out.
export default async function visitorRetention(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const days = retentionDays()
    const result = await runRetention(dbOf(container), { now: new Date(), retentionDays: days })
    logger.info(
      `[visitor-tracking] retention ${days} d: aggregated ${result.aggregated.length} day(s), ` +
        `deleted ${result.deleted_events} event(s), ${result.deleted_visitors} visitor(s) and ${result.deleted_ip_info} ip lookup(s)`
    )
  } catch (error) {
    logger.error(trackingFailureLine("retention", error))
  }
}

export const config = {
  name: "visitor-retention",
  // Server time; the work is idempotent and keyed to Los Angeles days inside.
  schedule: "20 3 * * *",
}
