import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { reconcileAll } from "../lib/inventory/settle"

// Safety net for the inventory movement ledger: compares every stock level with
// the ledger's newest row and records what no event recorded (a lost event, a
// direct database edit). The first run also writes each level's starting row.
// Logs counts only.
export default async function reconcileInventoryLedgerJob(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { info(m: string): void; error(m: string): void }
  try {
    const result = await reconcileAll(container, { source: "job" })
    if (result.baselines || result.changes) {
      logger.info(
        `[inventory-ledger] reconcile: ${result.levels} levels, ${result.baselines} starting rows, ${result.changes} unrecorded changes`
      )
    }
  } catch (error) {
    logger.error(`[inventory-ledger] reconcile failed: ${(error as Error).message}`)
  }
}

export const config = {
  name: "reconcile-inventory-ledger",
  // Every 15 minutes (server time). Cheap: two queries unless something differs.
  schedule: "*/15 * * * *",
}
