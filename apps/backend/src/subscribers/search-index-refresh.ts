import { catalogChangeEvents } from "../lib/storefront-revalidation/events"
import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { refreshCatalogNow } from "../lib/search/catalog"
import { createSearchDb } from "../lib/search/service-db"

// Keeps the smart-search index close to the catalog: price list and price edits, stock movements and
// product changes refresh the search document table instead of waiting for the next lazy refresh
// (SMART_SEARCH_INDEX_TTL_SEC, 60 s). Price events are the pricing module's internal ones (Medusa has no
// public workflow event for price lists yet); the TTL covers a missed one. Events arrive in bursts (a bulk edit fires one per row), so
// refreshes are debounced to one per DEBOUNCE_MS and never overlap. The event bus delivers an event to
// one process: the others pick the change up from the table within their own TTL (the snapshot is
// rebuilt from a table fingerprint, so they converge too).

const DEBOUNCE_MS = 3_000

let timer: ReturnType<typeof setTimeout> | null = null
let refreshing = false
let dirty = false

export default async function searchIndexRefresh({ container }: SubscriberArgs<unknown>) {
  dirty = true
  const schedule = () => {
    if (timer || refreshing) return
    timer = setTimeout(() => {
      timer = null
      dirty = false
      refreshing = true
      void (async () => {
        try {
          await refreshCatalogNow(createSearchDb(container))
        } catch (error) {
          console.warn(`[smart-search] event refresh failed: ${error instanceof Error ? error.message : String(error)}`)
        } finally {
          refreshing = false
          if (dirty) schedule()
        }
      })()
    }, DEBOUNCE_MS)
    timer.unref?.()
  }
  schedule()
}

export const config: SubscriberConfig = {
  event: catalogChangeEvents,
}
