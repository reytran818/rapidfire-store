import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { runCashAppReminders } from "../lib/lifecycle/cashapp-reminder"
import { runExclusive } from "../lib/lifecycle/lock"

// One email per unpaid Cash App order, a day before the auto-cancel (Abandoned carts / email settings in the
// admin switch it off or change the lead time). Every 15 minutes; idempotent per payment.
export default async function cashAppPaymentReminder(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    await runExclusive(container, "email-lifecycle:cashapp-payment-reminder", async () => {
      const summary = await runCashAppReminders(container)
      if (summary.sent) {
        logger.info(`[cashapp-reminder] checked=${summary.checked} sent=${summary.sent}`)
      }
    })
  } catch (error) {
    logger.error(`[cashapp-reminder] run failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "cashapp-payment-reminder",
  schedule: "*/15 * * * *",
}
