import type { CatalogPlan } from "./catalog"

/** Optional edge adapter. Receives catalog-only tags and path patterns. */
export type CatalogEdgePurge = (plan: CatalogPlan) => Promise<void>

// No Cloudflare credentials or external calls by default. An operator can supply
// an adapter that expands country/path patterns and purges the configured zone.
export async function purgeCatalogEdge(plan: CatalogPlan, adapter?: CatalogEdgePurge): Promise<boolean> {
  if (!adapter) return false
  await adapter(plan)
  return true
}
