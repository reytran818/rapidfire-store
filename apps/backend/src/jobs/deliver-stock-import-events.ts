import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { deliverStockImportEvents } from "../lib/inventory/restock/event-delivery"

export default async function deliverStockImportEventsJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const result = await deliverStockImportEvents(container)
    if (result.failed) logger.warn(`[stock-import-events] ${result.failed} deliveries remain pending.`)
  } catch {
    logger.error("[stock-import-events] Delivery scan failed; pending events will be retried.")
  }
}

export const config = {
  name: "deliver-stock-import-events",
  schedule: "* * * * *",
}
