import "server-only"

import { getRuntimeBackendUrl } from "@lib/util/backend-url"
import { boundedCatalogRead } from "@lib/util/bounded-read"
import type { RecommendationCard } from "./recommendations"

/**
 * "Customers also bought" for the server-rendered product page rail.
 *
 * The product page is a static, edge-cached copy that Next regenerates in the background. When it re-fetches a stale
 * data-cache entry during that regeneration it drops the request's abort signal (next/dist/server/lib/patch-fetch.js,
 * doOriginalFetch(isStale)), so the signal-only bound in ./recommendations could let a stalled backend hold the page.
 * This read goes through boundedCatalogRead instead: the COMPLETE read (request, headers and body) is raced against the
 * render deadline (renderBoundMs), and the bounded undici dispatcher, which Next passes through, ends the socket itself.
 * A timeout or any failure renders the empty rail, never an error. With `failLoudly` (the product page rail, which runs
 * inside withinRailBudget) a failure rejects instead, so the budget sees a give-up and keeps that render only 15 s
 * rather than storing the empty rail for 5 minutes (review speed-catalog-pages-fix1 finding 5). The browser keeps using getAlsoBought: this module
 * is server only, so client JavaScript is unchanged.
 */
export async function getAlsoBoughtForPage(
  productId: string,
  limit: number,
  opts: { failLoudly?: boolean } = {}
): Promise<RecommendationCard[]> {
  if (!productId) return []
  const url = new URL("/store/recommendations/also-bought", getRuntimeBackendUrl())
  url.searchParams.set("product_id", productId)
  url.searchParams.set("limit", String(limit))
  const headers: Record<string, string> = {}
  const key = process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY
  if (key) headers["x-publishable-api-key"] = key
  try {
    return await boundedCatalogRead(async ({ signal, dispatcher }) => {
      const response = await fetch(url.toString(), {
        method: "GET",
        headers,
        next: { revalidate: 600, tags: ["recommendations"] },
        signal,
        ...(dispatcher ? { dispatcher } : {}),
      } as RequestInit)
      if (!response.ok) {
        if (opts.failLoudly) throw new Error(`also-bought answered ${response.status}`)
        return []
      }
      const body = (await response.json()) as { items?: RecommendationCard[] } | null
      return body?.items ?? []
    })
  } catch (error) {
    if (opts.failLoudly) throw error
    return []
  }
}
