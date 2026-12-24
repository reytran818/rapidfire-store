import fs from "node:fs"
import path from "node:path"
import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import {
  ConvexDoc,
  describeImportGuard,
  resolveAllowReset,
  resolveDryRun,
  resolveStockMode,
  syncConvexCatalog,
} from "../lib/convex-catalog-sync"
import { openConvexExport } from "../lib/convex-export"
import { requireWarehouse } from "../lib/store-bootstrap"

// Reads a table from a `npx convex export` (.zip or unzipped directory) via the
// shared export reader, falling back to the JSON dumps (<table>.json) used for
// the public catalog sample.
async function readTable(source: string, table: string): Promise<ConvexDoc[]> {
  const json = path.join(source, `${table}.json`)
  if (fs.existsSync(json)) {
    const parsed = JSON.parse(fs.readFileSync(json, "utf8"))
    return Array.isArray(parsed) ? parsed : parsed.value
  }
  const exported = await openConvexExport(source)
  if (!exported.has(table)) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `No ${table} data found in ${source}`
    )
  }
  return exported.readAll<ConvexDoc>(table)
}

export default async function importConvex({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  // Fail early, before reading the export, if the store was never bootstrapped.
  await requireWarehouse(container)
  const stockMode = resolveStockMode(process.env.IMPORT_STOCK)
  logger.info(
    stockMode === "set"
      ? "IMPORT_STOCK=set: warehouse stock will be OVERWRITTEN with the Convex numbers"
      : "IMPORT_STOCK=missing: existing warehouse stock is kept"
  )

  const dir = process.env.CONVEX_EXPORT_PATH ?? process.env.CONVEX_EXPORT_DIR
  if (!dir) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Set CONVEX_EXPORT_PATH to the Convex export (.zip or directory)"
    )
  }
  const categories = await readTable(dir, "categories")
  const products = await readTable(dir, "products")
  logger.info(
    `Loaded ${categories.length} categories and ${products.length} products`
  )

  const allowReset = resolveAllowReset(process.env.IMPORT_ALLOW_RESET)
  const dryRun = resolveDryRun(process.env.IMPORT_DRY_RUN)
  if (dryRun) {
    // Plans the whole sync and writes nothing: counts and ids only.
    const guard = await describeImportGuard(container, allowReset)
    const plan = await syncConvexCatalog(container, {
      allowReset,
      dryRun: true,
      categories,
      products,
      draftMissing: true,
      stockMode,
      log: (message) => logger.info(message),
    })
    logger.info(
      `IMPORT_DRY_RUN (nothing written): ${plan.created} products to create, ${plan.updated} to update, ` +
        `${plan.unchanged} unchanged, ${plan.drafted} to draft, ${plan.categories_created} categories to create, ` +
        `${plan.prices_changed} products with base prices that would change, ` +
        `${plan.variant_ids_to_delete.length} variants would be deleted, ${plan.failed.length} failed; ` +
        (guard.would_refuse
          ? "the import WOULD BE REFUSED (the store has orders; set IMPORT_ALLOW_RESET=true to allow it)"
          : guard.has_orders
            ? "the store has orders; IMPORT_ALLOW_RESET=true is set, so it would run"
            : "the store has no orders, so it would run")
    )
    plan.variant_ids_to_delete.forEach((id) => logger.info(`  would delete variant ${id}`))
    plan.failed.forEach((f) => logger.warn(`  ${f}`))
    return
  }

  const result = await syncConvexCatalog(container, {
    allowReset,
    categories,
    products,
    draftMissing: true,
    stockMode,
    log: (message) => logger.info(message),
  })

  logger.info(
    `Products: ${result.created} created, ${result.updated} updated, ` +
      `${result.unchanged} unchanged, ${result.drafted} drafted, ` +
      `${result.variants_deleted} variants deleted, ` +
      `${result.inventory_items_created} inventory items created, ` +
      `${result.levels_set} levels set, ${result.failed.length} failed`
  )
  result.failed.forEach((f) => logger.warn(`  ${f}`))
}
