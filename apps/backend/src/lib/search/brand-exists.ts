// Does a published product carry this brand slug? One indexed lookup on the search table (GIN on brand_slugs),
// scoped to the publishable key's sales channels like every other search read. Used by the storefront's unknown
// address gate (a brand page cannot report its own 404 once its shell has streamed).

import { queryRows, pgTextArray, type Db } from "./db"
import { SEARCH_TABLE } from "./schema-sql"

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/

export function normalizeBrandSlug(raw: unknown): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== "string") return null
  // Exact text only: the brand page matches slugs case-sensitively (the index stores lowercase), so a case variant
  // or padded slug is NOT a brand. Folding it here would let every permutation become a stored 200 page.
  return SLUG_RE.test(value) ? value : null
}

export async function brandExists(db: Db, rawSlug: unknown, salesChannelIds?: string[]): Promise<boolean> {
  const slug = normalizeBrandSlug(rawSlug)
  if (!slug || !salesChannelIds?.length) return false
  const rows = await queryRows(
    db,
    `select 1 as ok from "${SEARCH_TABLE}" where brand_slugs @> ?::text[] and sales_channel_ids && ?::text[] limit 1`,
    [pgTextArray([slug]), pgTextArray(salesChannelIds)]
  )
  return rows.length > 0
}
