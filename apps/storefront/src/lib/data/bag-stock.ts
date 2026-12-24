import "server-only"

import { sdk } from "@lib/config"
import { HttpTypes } from "@medusajs/types"
import { getRegion } from "./regions"

/**
 * Units left for the variants of the given products, read fresh (never from the data cache): the stock of what is in a
 * bag. Only for `/api/shell`, which is private and uncached; the edge-cached catalog pages must not import this file.
 * Same rule as the catalog tiles (null = stock is not tracked).
 */
export async function variantStockOf(
  countryCode: string,
  productIds: string[]
): Promise<Record<string, number | null>> {
  const ids = Array.from(new Set(productIds))
  if (ids.length === 0) return {}
  const region = await getRegion(countryCode)
  if (!region) return {}
  const stock: Record<string, number | null> = {}
  // Bound each read, never the bag's coverage. Sequential chunks also bound backend concurrency.
  for (let at = 0; at < ids.length; at += 50) {
    const chunk = ids.slice(at, at + 50)
    const { products } = await sdk.client.fetch<{ products: HttpTypes.StoreProduct[] }>(`/store/products`, {
      method: "GET",
      query: {
        id: chunk,
        limit: chunk.length,
        region_id: region.id,
        fields: "id,variants.id,variants.manage_inventory,variants.allow_backorder,+variants.inventory_quantity",
      },
      cache: "no-store",
    })
    for (const product of products) {
      for (const v of product.variants ?? []) {
        stock[v.id] = v.manage_inventory && !v.allow_backorder ? v.inventory_quantity ?? 0 : null
      }
    }
  }
  return stock
}
