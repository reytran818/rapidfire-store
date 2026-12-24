import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { loadEmailRuntimeConfig } from "../lib/email/config"
import { runExclusive } from "../lib/lifecycle/lock"
import { runReorderReminders } from "../lib/stock-alerts/reorder-runner"

// "Running low?" reminders to confirmed subscribers. Off unless the admin switch (email settings) is on; then at most
// one reminder per customer per seven days. Hourly, at minute 17 so it does not run with the other jobs.
export default async function reorderRemindersJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    await runExclusive(container, "email-lifecycle:reorder-reminders", async () => {
      const summary = await runReorderReminders(container, loadEmailRuntimeConfig())
      if (summary.status === "ran" && (summary.sent || Object.keys(summary.skipped).length)) {
        logger.info(`[reorder-reminders] checked=${summary.checked} sent=${summary.sent} skipped=${JSON.stringify(summary.skipped)}`)
      }
    })
  } catch (error) {
    logger.error(`[reorder-reminders] run failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "reorder-reminders",
  schedule: "17 * * * *",
}
