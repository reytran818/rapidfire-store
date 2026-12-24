import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { loadStoreContext } from "./catalog"
import type { DealConfig } from "./config"
import { prepareBundle, type BundleSelection } from "./bundle-service"
import type { CartItemForBundles } from "./guard"

type Query = { graph(args: Record<string, unknown>): Promise<{ data: unknown[] }> }
type CartRow = {
  sales_channel_id?: string | null
  region_id?: string | null
  items?: Array<{ id?: string; variant_id?: string | null; product_id?: string | null }> | null
}

/**
 * What each deal bundle in a cart costs TODAY: the same `prepareBundle` the builder used when the bundle was added, run on the
 * units now in the cart. Returns cents per instance id, or null when the pick can no longer be priced (not eligible, out of
 * stock, a deal rule). Infrastructure errors are not swallowed. Bundles of unknown or inactive deals are left out (the other
 * checks refuse them). Only for carts where no money has moved.
 */
export async function repriceBundles(
  container: Pick<MedusaContainer, "resolve">,
  cartId: string,
  items: CartItemForBundles[],
  deals: Map<string, DealConfig>
): Promise<Map<string, number | null>> {
  const instances = new Map<string, { deal: DealConfig; variationIndex: number; lines: Array<{ variant_id: string; quantity: number }> }>()
  for (const item of items) {
    const meta = (item.metadata?.bundle ?? null) as { instance_id?: string; deal_id?: string; variation_index?: number } | null
    if (!meta?.instance_id || !item.variant_id) continue
    const deal = deals.get(String(meta.deal_id))
    if (!deal || deal.status !== "active") continue
    const entry = instances.get(meta.instance_id) ?? { deal, variationIndex: Number(meta.variation_index), lines: [] }
    entry.lines.push({ variant_id: item.variant_id, quantity: Number(item.quantity) })
    instances.set(meta.instance_id, entry)
  }
  const result = new Map<string, number | null>()
  if (!instances.size) return result

  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
  const { data } = await query.graph({
    entity: "cart",
    fields: ["id", "sales_channel_id", "region_id", "items.id", "items.variant_id", "items.product_id"],
    filters: { id: cartId },
  })
  const cart = data[0] as CartRow | undefined
  const productOf = new Map((cart?.items ?? []).filter((i) => i.variant_id && i.product_id).map((i) => [i.variant_id as string, i.product_id as string]))
  const ctx = await loadStoreContext(container, { salesChannelId: cart?.sales_channel_id, regionId: cart?.region_id })

  for (const [instanceId, entry] of instances) {
    const perProduct = new Map<string, number>()
    let known = true
    for (const line of entry.lines) {
      const productId = productOf.get(line.variant_id)
      if (!productId) {
        known = false
        break
      }
      perProduct.set(productId, (perProduct.get(productId) ?? 0) + line.quantity)
    }
    if (!known) {
      result.set(instanceId, null)
      continue
    }
    const selections: BundleSelection[] = Array.from(perProduct, ([product_id, quantity]) => ({ product_id, quantity }))
    try {
      const prepared = await prepareBundle(container, { deal: entry.deal, variationIndex: entry.variationIndex, selections, ctx })
      result.set(instanceId, prepared.total_cents)
    } catch (error) {
      // A pick the deal no longer accepts is a changed bundle; anything else (database, pricing) fails the check closed.
      if (error instanceof MedusaError && error.type === MedusaError.Types.INVALID_DATA) {
        result.set(instanceId, null)
        continue
      }
      throw error
    }
  }
  return result
}
