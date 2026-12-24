import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys, InventoryEvents } from "@medusajs/framework/utils"
import { loadEmailRuntimeConfig } from "../lib/email/config"
import { runExclusive } from "../lib/lifecycle/lock"
import { notifyRestocked } from "../lib/stock-alerts/service"

// A stock change can make a waited-for size buyable: send its one back-in-stock email now (the 15-minute job is the
// backstop for a missed event). The shared lock key serialises this with the job; a run that finds the lock held
// is skipped and the job picks the request up.
export default async function stockAlertRestockSubscriber({ container }: SubscriberArgs<unknown>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { info(m: string): void; warn(m: string): void }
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
    logger.warn(`[stock-alerts] restock check failed: ${(error as Error).message}`)
  }
}

export const config: SubscriberConfig = {
  event: [InventoryEvents.INVENTORY_LEVEL_CREATED, InventoryEvents.INVENTORY_LEVEL_UPDATED, InventoryEvents.RESERVATION_ITEM_DELETED],
  context: { subscriberId: "stock-alert-restock" },
}
