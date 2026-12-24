/**
 * Take pg_dump -Fc rapidfire_medusa first, before running with --confirm.
 * npx medusa exec ./src/scripts/convert-flower-pools-to-half-grams.ts
 * npx medusa exec ./src/scripts/convert-flower-pools-to-half-grams.ts -- --confirm
 * Dry run by default. Stop catalog imports and checkout writes for the maintenance window.
 * Each pool converts atomically under its inventory lock. Changed snapshots are skipped.
 */
import type { ExecArgs } from "@medusajs/framework/types"
import { runForecast } from "../lib/forecasting/run"
import { conversionConfirmed, convertFlowerPools } from "../lib/inventory/convert-pools"

export default async function convert({ container, args }: ExecArgs) {
  const logger = container.resolve("logger")
  const confirm = conversionConfirmed(args, process.argv)
  const result = await convertFlowerPools(container, confirm, (line) => logger.info(line))
  if (result.converted) await runForecast(container, { trigger: "flower-unit-conversion", waitSeconds: 10 })
  if (result.refused) throw new Error(`${result.refused} pools were refused; review the dry run before proceeding.`)
}
