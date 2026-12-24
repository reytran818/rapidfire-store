import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { loadEmailRuntimeConfig } from "../lib/email/config"
import { runExclusive } from "../lib/lifecycle/lock"
import { notifyRestocked } from "../lib/stock-alerts/service"

// Backstop for the restock subscriber, and the expiry of old back-in-stock requests. Every 15 minutes.
export default async function stockAlertsJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    await runExclusive(container, "email-lifecycle:stock-alerts", async () => {
      const summary = await notifyRestocked(container, loadEmailRuntimeConfig())
      if (summary.sent || summary.cancelled || summary.expired) {
        logger.info(
          `[stock-alerts] checked=${summary.checked} sent=${summary.sent} held=${summary.held} cancelled=${summary.cancelled} expired=${summary.expired}`
        )
      }
    })
  } catch (error) {
    logger.error(`[stock-alerts] run failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "stock-alerts",
  schedule: "*/15 * * * *",
}
