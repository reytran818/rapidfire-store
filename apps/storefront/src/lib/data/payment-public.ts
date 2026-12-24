import "server-only"

import { sdk } from "@lib/config"
import type { HttpTypes } from "@medusajs/types"

/**
 * Which payment providers a region enables, for the Help and About pages (cached at the edge, so no sign-in token and no
 * `no-store`). The checkout keeps `listCartPaymentMethods`. A change in the admin shows within the cache time.
 */
export async function listPublicPaymentMethods(regionId: string): Promise<HttpTypes.StorePaymentProvider[] | null> {
  return sdk.client
    .fetch<HttpTypes.StorePaymentProviderListResponse>("/store/payment-providers", {
      method: "GET",
      query: { region_id: regionId },
      next: { revalidate: 300, tags: ["payment-providers"] },
      cache: "force-cache",
    })
    .then(({ payment_providers }) => [...payment_providers].sort((a, b) => (a.id > b.id ? 1 : -1)))
    .catch(() => null)
}
