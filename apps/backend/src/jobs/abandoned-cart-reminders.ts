import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { runAbandonedCartReminders } from "../lib/lifecycle/abandoned-runner"
import { runExclusive } from "../lib/lifecycle/lock"

// Abandoned-checkout reminders (24 h and 72 h by default, at most 2 per cart). Does nothing until staff switch
// it on in the admin ("Abandoned carts"); nothing is emailed unless an email provider is configured.
// Every 15 minutes; the idempotency keys make a repeated or overlapping run harmless.
export default async function abandonedCartReminders(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    // One run at a time across processes (the lock is shared when Redis is configured).
    await runExclusive(container, "email-lifecycle:abandoned-cart-reminders", async () => {
      const summary = await runAbandonedCartReminders(container)
      if (summary.enabled || summary.recovered) {
        logger.info(
          `[abandoned-carts] considered=${summary.considered} sent=${summary.sent} failed=${summary.failed} ` +
            `recovered=${summary.recovered} skipped=${JSON.stringify(summary.skipped)}`
        )
      }
    })
  } catch (error) {
    logger.error(`[abandoned-carts] run failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "abandoned-cart-reminders",
  schedule: "*/15 * * * *",
}
