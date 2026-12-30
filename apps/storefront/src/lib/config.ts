import { ShopperMessage } from "@lib/util/action-result"
import { getRuntimeBackendUrl } from "@lib/util/backend-url"
import { getRequestShopperIp, getShopperIp } from "@lib/util/shopper-ip"
import { boundedCatalogRead } from "@lib/util/bounded-read"
import { goesThroughDataCache, isPublicCatalogRead } from "@lib/util/public-catalog-read"
import Medusa, { FetchArgs, FetchInput } from "@medusajs/js-sdk"

const MEDUSA_BACKEND_URL = getRuntimeBackendUrl()

export const sdk = new Medusa({
  baseUrl: MEDUSA_BACKEND_URL,
  debug: process.env.NODE_ENV === "development",
  publishableKey: process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY,
})

const originalFetch = sdk.client.fetch.bind(sdk.client)

/** True when the call is cached in Next's data cache, i.e. shared across shoppers. */
export const usesDataCache = (init?: FetchArgs) => goesThroughDataCache(init as never)

sdk.client.fetch = async <T>(
  input: FetchInput,
  init?: FetchArgs
): Promise<T> => {
  const headers = init?.headers ?? {}
  let localeHeader: Record<string, string | null> | undefined
  // A fetch that goes through Next's data cache (`force-cache`, a revalidate time or tags) is shared by every shopper, so
  // it must not read this shopper's locale cookie: reading it also makes the page that made the call render per request,
  // which would keep every catalog page out of the edge cache (docs/edge-caching.md).
  if (!usesDataCache(init)) {
    try {
      const { getLocaleHeader } = await import("@lib/util/get-locale-header")
      localeHeader = await getLocaleHeader()
      headers["x-medusa-locale"] ??= localeHeader["x-medusa-locale"]
    } catch {}
  }

  // The backend's per-IP limits (deals, payment pricing, store credit, auth, ...) see only the Next server unless the
  // shopper's address is forwarded. Inside withShopperIp that address is already known; otherwise every UNCACHED call made
  // in a request context forwards it (lib/util/shopper-ip.ts). A cached call is shared by every shopper and never carries one
  // (and must not read request headers, which would make its page render per request).
  const shopperIp = getShopperIp() ?? (usesDataCache(init) ? undefined : await getRequestShopperIp())

  const newHeaders = {
    ...localeHeader,
    ...(shopperIp ? { "x-forwarded-for": shopperIp } : {}),
    ...headers,
  }
  init = {
    ...init,
    headers: newHeaders,
  }
  // Only PUBLIC catalog reads on the server (lib/util/public-catalog-read.ts: shared data-cache GETs of catalog paths,
  // no Authorization or Cookie, not scoped to a cart, customer or order) are bounded by the render's one deadline
  // (lib/util/bounded-read.ts): the deadline is enforced on the complete awaited read, because Next drops the signal
  // when it re-fetches a stale cache entry, and a bounded dispatcher limits the socket. Every other call, cached or
  // not (the account read, orders, a cart's shipping options, cart and payment writes), is passed on unchanged.
  if (typeof window === "undefined" && isPublicCatalogRead(input, init as never)) {
    const callerSignal = (init as { signal?: AbortSignal | null }).signal
    const bounded = init
    return boundedCatalogRead<T>(
      ({ signal, dispatcher }) =>
        originalFetch<T>(input, { ...bounded, signal, ...(dispatcher ? { dispatcher } : {}) } as FetchArgs),
      callerSignal
    )
  }
  // FetchError drops the response code. Only a server-side store write can
  // request its own one-use marker from shopperResponse. Never vary cache keys.
  if (typeof window !== "undefined" || typeof input !== "string" || !(input.startsWith("/store/") || input.startsWith("/auth/")) ||
      !init.method || /^(GET|HEAD)$/i.test(init.method) || usesDataCache(init)) {
    return originalFetch(input, init)
  }
  const marker = crypto.randomUUID()
  try {
    return await originalFetch<T>(input, { ...init, headers: { ...newHeaders, "x-rf-refusal": marker } })
  } catch (error) {
    const status = (error as { status?: number } | null)?.status
    if (error instanceof Error && status && status >= 400 && status < 500 && error.message.startsWith(marker)) {
      throw Object.assign(new ShopperMessage(error.message.slice(marker.length)), { status })
    }
    throw error
  }
}
