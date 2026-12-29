import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  deleteProductCategoriesWorkflow,
  deleteProductsWorkflow,
  deleteRegionsWorkflow,
  deleteShippingOptionsWorkflow,
  deleteStockLocationsWorkflow,
  updateStoresWorkflow,
} from "@medusajs/medusa/core-flows"

// Removes what the starter of create-medusa-app seeds: four products, four categories, the Europe region and the European
// warehouse with its shipping options. Only for an old local database that ran that seed. It knows them by name, so
// nothing that staff or an import made is touched. Without REMOVE_DEMO_DATA=delete it only lists what it would delete:
//   npx medusa exec ./src/scripts/remove-demo-data.ts
const PRODUCTS = ["t-shirt", "sweatshirt", "sweatpants", "shorts"]
const CATEGORIES = ["shirts", "sweatshirts", "pants", "merch"]
const WAREHOUSE = "European Warehouse"
const REGION = "Europe"

type Row = { id: string; name?: string; handle?: string; metadata?: Record<string, unknown> | null; service_zone?: { fulfillment_set?: { name?: string } } }

export default async function removeDemoData({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const read = async (entity: string, fields: string[], filters: Record<string, unknown> = {}): Promise<Row[]> =>
    (await query.graph({ entity, fields, filters } as never)).data as Row[]
  const imported = (row: Row) => !!row.metadata?.legacy_id

  const products = (await read("product", ["id", "handle", "metadata"], { handle: PRODUCTS })).filter((row) => !imported(row))
  const categories = (await read("product_category", ["id", "handle", "metadata"], { handle: CATEGORIES })).filter((row) => !imported(row))
  const options = (await read("shipping_option", ["id", "name", "service_zone.fulfillment_set.name"]))
    .filter((row) => row.service_zone?.fulfillment_set?.name === `${WAREHOUSE} delivery`)
  const locations = await read("stock_location", ["id", "name"], { name: WAREHOUSE })
  const regions = await read("region", ["id", "name"], { name: REGION, currency_code: "eur" })

  const found = { products, categories, "shipping options": options, "stock locations": locations, regions }
  for (const [kind, rows] of Object.entries(found)) {
    logger.info(`Demo ${kind}: ${rows.map((row) => `${row.handle ?? row.name} (${row.id})`).join(", ") || "none"}`)
  }
  if (process.env.REMOVE_DEMO_DATA !== "delete") {
    logger.info("Nothing was deleted. Set REMOVE_DEMO_DATA=delete to delete the records listed above.")
    return
  }
  const ids = (rows: Row[]) => rows.map((row) => row.id)
  if (products.length) await deleteProductsWorkflow(container).run({ input: { ids: ids(products) } })
  if (categories.length) await deleteProductCategoriesWorkflow(container).run({ input: ids(categories) })
  if (options.length) await deleteShippingOptionsWorkflow(container).run({ input: { ids: ids(options) } })
  if (locations.length) await deleteStockLocationsWorkflow(container).run({ input: { ids: ids(locations) } })
  if (regions.length) await deleteRegionsWorkflow(container).run({ input: { ids: ids(regions) } })
  if (regions.length) {
    // The seed also made EUR the currency of the store.
    const [store] = await read("store", ["id"])
    await updateStoresWorkflow(container).run({
      input: { selector: { id: store.id }, update: { name: "Rapidfire", supported_currencies: [{ currency_code: "usd", is_default: true }] } },
    })
  }
  logger.info("The demo records listed above were deleted.")
}
