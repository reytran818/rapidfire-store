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

// Removes the demo catalog, Europe region and European warehouse that
// create-medusa-app seeds, leaving only data imported from Convex.
// Run once: npx medusa exec ./src/scripts/remove-demo-data.ts
export default async function removeDemoData({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "metadata"],
  })
  const demoProductIds = products
    .filter((p: any) => !p.metadata?.legacy_id)
    .map((p: any) => p.id)
  if (demoProductIds.length) {
    await deleteProductsWorkflow(container).run({ input: { ids: demoProductIds } })
  }

  const { data: categories } = await query.graph({
    entity: "product_category",
    fields: ["id", "metadata"],
  })
  const demoCategoryIds = categories
    .filter((c: any) => !c.metadata?.legacy_id)
    .map((c: any) => c.id)
  if (demoCategoryIds.length) {
    await deleteProductCategoriesWorkflow(container).run({ input: demoCategoryIds })
  }

  const { data: shippingOptions } = await query.graph({
    entity: "shipping_option",
    fields: ["id"],
  })
  if (shippingOptions.length) {
    await deleteShippingOptionsWorkflow(container).run({
      input: { ids: shippingOptions.map((s: any) => s.id) },
    })
  }

  const { data: locations } = await query.graph({
    entity: "stock_location",
    fields: ["id", "name"],
    filters: { name: "European Warehouse" },
  })
  if (locations.length) {
    await deleteStockLocationsWorkflow(container).run({
      input: { ids: locations.map((l: any) => l.id) },
    })
  }

  const { data: regions } = await query.graph({
    entity: "region",
    fields: ["id"],
    filters: { currency_code: "eur" },
  })
  if (regions.length) {
    await deleteRegionsWorkflow(container).run({
      input: { ids: regions.map((r: any) => r.id) },
    })
  }

  const { data: [store] } = await query.graph({ entity: "store", fields: ["id"] })
  await updateStoresWorkflow(container).run({
    input: {
      selector: { id: store.id },
      update: {
        name: "Rapidfire",
        supported_currencies: [{ currency_code: "usd", is_default: true }],
      },
    },
  })

  logger.info(
    `Removed ${demoProductIds.length} demo products, ${demoCategoryIds.length} categories, ` +
    `${shippingOptions.length} shipping options, ${locations.length} stock locations, ${regions.length} regions`
  )
}
