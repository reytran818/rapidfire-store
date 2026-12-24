import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { syncSalePrices } from "../lib/sale-prices"
import { assertImportAllowed, resolveAllowReset, resolveDryRun } from "../lib/convex-catalog-sync"

// Rebuilds the "Rapid Fire sale" price list from the CURRENT variant metadata
// (variant.metadata.sale_price, dollars): no Convex export needed. Idempotent;
// a second run changes nothing. It also runs at the end of import-convex.ts.
//
//   npx medusa exec ./src/scripts/sync-sale-prices.ts
//   SALE_PRICES_DRY_RUN=true npx medusa exec ./src/scripts/sync-sale-prices.ts   # counts only
//
// Metadata is legacy import data: running this resets the list to it, so edits
// staff made in Pricing -> price lists are overwritten. Like the catalog import,
// it refuses once the store has any order unless IMPORT_ALLOW_RESET=true (a dry
// run never refuses). Output is counts only.
export default async function syncSalePricesScript({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const dryRun = resolveDryRun(process.env.SALE_PRICES_DRY_RUN, "SALE_PRICES_DRY_RUN")
  if (dryRun) {
    logger.info("SALE_PRICES_DRY_RUN: nothing will be written")
  }

  if (!dryRun) {
    await assertImportAllowed(container, resolveAllowReset(process.env.IMPORT_ALLOW_RESET))
  }

  const r = await syncSalePrices(container, {
    dryRun,
    log: (message) => logger.info(message),
  })

  const verb = dryRun ? ["to add", "to update", "to remove"] : ["added", "updated", "removed"]
  logger.info(
    `${dryRun ? "Would put" : "Price list has"} ${r.on_sale} variants on sale: ` +
      `${r.created} ${verb[0]}, ${r.updated} ${verb[1]}, ${r.removed} ${verb[2]}, ` +
      `${r.unchanged} unchanged. Ignored ${r.ignored} ` +
      `(${r.ignored_not_lower} sale price not lower than the regular price, ` +
      `${r.ignored_no_regular_price} with no regular price). ` +
      `Price list: ${r.price_list_id ?? "none"}${r.price_list_created ? " (created)" : ""}`
  )
  r.warnings.forEach((w) => logger.warn(w))
}
