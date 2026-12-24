import { CATALOG_FETCH_MAX_MS, renderBoundMs, renderBoundSignal } from "@lib/util/render-deadline"
import { catalogDispatcher } from "@lib/util/catalog-transport"

/** A public catalog read that ran out of its render time. No HTTP status, so readCatalog treats it as retryable. */
export class CatalogReadTimeout extends Error {
  constructor(ms: number) {
    super(`catalog read timed out after ${ms} ms`)
    this.name = "CatalogReadTimeout"
  }
}

export type BoundedTransport = { signal: AbortSignal; dispatcher?: object }

/**
 * Runs one public catalog read inside the render deadline, enforced on the COMPLETE awaited read (request, response
 * and body parsing), not only through the abort signal.
 *
 * Why both: Next 15.5 drops the signal when it re-fetches a stale data-cache entry during a page revalidation
 * (`patch-fetch.js`, `doOriginalFetch(isStale)`), so a signal alone lets a stalled backend hold the render with no limit.
 * The race below ends the wait at the deadline whatever Next does with the signal; the dispatcher
 * (lib/util/catalog-transport.ts) is passed through by Next and ends the socket itself after CATALOG_FETCH_MAX_MS,
 * so the abandoned request does not linger either. The signal still ends a normal (non-stale) request early.
 */
export async function boundedCatalogRead<T>(
  start: (transport: BoundedTransport) => Promise<T>,
  callerSignal?: AbortSignal | null,
  now: number = Date.now()
): Promise<T> {
  const ms = renderBoundMs(now)
  const signal = renderBoundSignal(callerSignal, now)
  const dispatcher = await catalogDispatcher(CATALOG_FETCH_MAX_MS)
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CatalogReadTimeout(ms)), ms)
    onAbort = () => reject(signal.reason ?? new CatalogReadTimeout(ms))
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })
  })
  const read = start({ signal, ...(dispatcher ? { dispatcher } : {}) })
  // The race settles first on a timeout; the abandoned read may reject later. That is not an unhandled rejection.
  read.catch(() => undefined)
  try {
    return await Promise.race([read, deadline])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (onAbort) signal.removeEventListener("abort", onAbort)
  }
}
