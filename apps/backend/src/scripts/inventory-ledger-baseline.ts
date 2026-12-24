import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { reconcileAll } from "../lib/inventory/settle"

// Writes the inventory ledger's starting row for every stock level that has none,
// and records any difference between live stock and the ledger's last row. Idempotent:
// a second run writes nothing. The 15-minute job `reconcile-inventory-ledger` does the
// same; run this once after deploying the ledger so history starts from a known point.
//
//   npx medusa exec ./src/scripts/inventory-ledger-baseline.ts
//
// Output is counts only.
export default async function inventoryLedgerBaseline({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const result = await reconcileAll(container, { source: "script", note: "Starting point written by the baseline script." })
  logger.info(`inventory ledger: ${result.levels} levels, ${result.baselines} starting rows written, ${result.changes} differences recorded`)
}
