import { createRequestGeneration } from "@lib/util/request-generation"
import type { DetailProduct } from "@lib/util/product-detail"

/**
 * Client-side cache for the product sheet (GET /api/product-detail/<handle>).
 * `prefetchProduct` is called on tile hover/touch so opening the sheet is
 * instant; `loadProduct` dedupes in-flight requests.
 *
 * The service worker answers this route network first. Only when the network
 * fails or is slow does it answer with the copy on the device, marked
 * `x-rf-stale: 1`; such a copy is never kept here, and the sheet asks again
 * with `{ network: true }` (`x-rf-network: 1`, never answered from the device)
 * and swaps in the server's price and stock when they arrive.
 */
const requests = createRequestGeneration()
const TTL_MS = 60_000
const done = new Map<string, { at: number; product: DetailProduct | null }>()
const inflight = new Map<string, Promise<LoadedProduct>>()

export type LoadedProduct = {
  product: DetailProduct | null
  /** True when the service worker answered from the device (may be behind the server). */
  stale: boolean
}

/** A product loaded within the last minute (stock and price age fast), else undefined. */
export const peekProduct = (handle: string): DetailProduct | null | undefined => {
  const hit = done.get(handle)
  return hit && Date.now() - hit.at < TTL_MS ? hit.product : undefined
}

export function loadProduct(
  handle: string,
  countryCode: string,
  options: { network?: boolean } = {}
): Promise<LoadedProduct> {
  if (!options.network) {
    const fresh = peekProduct(handle)
    if (fresh !== undefined) return Promise.resolve({ product: fresh, stale: false })
    const pending = inflight.get(handle)
    if (pending) return pending
  }
  const current = requests.begin(handle)
  const request: Promise<LoadedProduct> = fetch(
    `/api/product-detail/${encodeURIComponent(handle)}?cc=${encodeURIComponent(countryCode)}`,
    options.network ? { headers: { "x-rf-network": "1" } } : undefined
  )
    .then(async (response) => {
      const stale = response.headers.get("x-rf-stale") === "1"
      if (response.status === 404) return { product: null, stale }
      if (!response.ok) throw new Error(`product ${response.status}`)
      const { product } = (await response.json()) as { product: DetailProduct | null }
      if (stale && product) delete product.comparisons
      return { product, stale }
    })
    .then((loaded) => {
      if (current() && !loaded.stale) done.set(handle, { at: Date.now(), product: loaded.product })
      return loaded
    })
    .finally(() => {
      if (inflight.get(handle) === request) inflight.delete(handle)
    })
  if (!options.network) inflight.set(handle, request)
  return request
}

export const prefetchProduct = (handle: string, countryCode: string) => {
  if (peekProduct(handle) !== undefined || inflight.has(handle)) return
  void loadProduct(handle, countryCode).catch(() => {})
}

