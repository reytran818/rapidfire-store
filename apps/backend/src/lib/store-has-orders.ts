import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

// True when the store has at least one order of any kind. Once it does, staff
// have been working in the catalog, so the import tools stop being first-load
// tools (see assertImportAllowed in convex-catalog-sync.ts).
export async function storeHasOrders(container: MedusaContainer): Promise<boolean> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "order",
    fields: ["id"],
    pagination: { skip: 0, take: 1 },
  })
  return (data ?? []).length > 0
}
