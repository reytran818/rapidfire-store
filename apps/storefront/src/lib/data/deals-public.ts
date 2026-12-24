import "server-only"

import { sdk } from "@lib/config"
import type { DealView } from "./deals"
import { keepBriefly } from "@lib/util/keep-briefly"

// Kept out of ./deals.ts on purpose: that module also holds the cart writers (cookies, sign-in token), and the Deals link
// in the header and the Deals page are part of edge-cached HTML, which must not import them (docs/edge-caching.md).

/** Live mix-and-match deals, cached for a minute and expired by the catalog revalidation (tag `deals`). */
export async function listDeals({ strict = false } = {}): Promise<DealView[]> {
  return sdk.client
    .fetch<{ deals: DealView[] }>("/store/deals", { method: "GET", next: { revalidate: 60, tags: ["deals"] } })
    .then((r) => r.deals)
    .catch(async (error: unknown) => {
      if (strict) throw error
      // The header's Deals link and the Deals page left out on a failed read: keep that render 15 s, not 5 minutes.
      await keepBriefly("deals", { bounded: true })
      return []
    })
}
