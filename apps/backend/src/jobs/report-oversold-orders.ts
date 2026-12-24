import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { scanRecentOrders } from "../lib/inventory/oversold-order"

// Every 15 minutes: the repair net behind the orderCreated hook (src/workflows/hooks/complete-cart-stock.ts). Looks at
// orders of the last 2 hours that are not canceled and, for any that draws on a shared pool now below zero and has no
// stock record yet, alerts staff and writes the record. Idempotent: a pass that finds nothing writes nothing.
export default async function reportOversoldOrders(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    const result = await scanRecentOrders(container)
    if (result.reported || result.failed || result.retry) {
      logger.info(`[pool-stock] oversold order check: ${result.scanned} scanned, ${result.reported} reported, ${result.retry} to retry, ${result.failed} failed`)
    }
  } catch (error) {
    logger.error(`[pool-stock] oversold order check failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "report-oversold-orders",
  schedule: "*/15 * * * *",
}
