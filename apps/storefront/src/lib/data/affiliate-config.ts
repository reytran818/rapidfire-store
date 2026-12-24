import "server-only"

import { sdk } from "@lib/config"
import type { AffiliateConfig } from "./affiliate"

/**
 * The public affiliate switches, for pages that are cached at the edge (footer link, FAQ). Same route as
 * `getAffiliateConfig` in ./affiliate.ts, but through the data cache for a minute instead of `no-store` (a no-store
 * fetch would make every page render per request). The apply form and checkout keep the uncached read.
 * Lives in its own module so the static pages never import the cookie-reading data layer.
 */
export async function getPublicAffiliateConfig(): Promise<AffiliateConfig | null> {
  try {
    return await sdk.client.fetch<AffiliateConfig>("/store/affiliates/config", {
      method: "GET",
      next: { revalidate: 60, tags: ["affiliate-config"] },
      cache: "force-cache",
    })
  } catch {
    return null
  }
}
