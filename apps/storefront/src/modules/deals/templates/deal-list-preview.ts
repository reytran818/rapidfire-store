import "server-only"

import { sdk } from "@lib/config"
import type { BuilderProduct, DealView } from "@lib/data/deals"

/** One public catalog read for the lead card. The other cards load their builder on intent. */
export async function getLeadDealPhotos(deal: DealView | undefined): Promise<string[]> {
  if (!deal) return []
  const variation = Math.min(deal.default_variation_index, Math.max(0, deal.variations.length - 1))
  try {
    const { products } = await sdk.client.fetch<{ products: BuilderProduct[] }>(
      `/store/deals/${encodeURIComponent(deal.id)}/products`,
      { method: "GET", query: { variation }, next: { revalidate: 60, tags: ["deals", "catalog:all", "catalog:list"] } }
    )
    return Array.from(new Set(products.flatMap(({ thumbnail }) => thumbnail ? [thumbnail] : []))).slice(0, 3)
  } catch {
    return []
  }
}
