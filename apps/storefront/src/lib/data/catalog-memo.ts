import { createTtlMemo } from "@lib/util/ttl-memo"
import type { CatalogItem } from "./catalog"

// The listing API answers every filter change and every "Load more". Rebuilding the index from the data cache's JSON
// each time would cost far more than the answer, so ONLY that route keeps it for a few seconds per process and shares
// one in-flight build (`listCatalogForApi` in catalog.ts). Page renders and the edge purge list never use it, and the
// revalidation webhook clears it before it expires tags, so it cannot hand an old price to a rebuilt page. This file
// is import-light on purpose: the webhook route imports it without pulling in the catalog crawl.
export const INDEX_TTL_MS = 15_000
export const indexMemo = createTtlMemo<CatalogItem[]>(INDEX_TTL_MS)
export const clearCatalogIndexMemo = (): void => indexMemo.clear()
