/**
 * How the browser loads a listing the server could not render (a degraded page: `unavailable` or `stale`). Every
 * visitor of that page asks /api/catalog for the same view, on a backend that is already slow, so the first ask is
 * spread over DEGRADED_FIRST_JITTER_MS, a failure is retried ONCE after a spread delay (or the server's Retry-After,
 * capped), and then the listing shows "Try again" (review speed-catalog-pages finding 3). A filter change, "Load more"
 * and the shopper's own "Try again" are not delayed.
 */
export const DEGRADED_FIRST_JITTER_MS = 1500
export const DEGRADED_RETRY_MS = 2000
export const DEGRADED_RETRY_JITTER_MS = 2000
export const MAX_RETRY_AFTER_MS = 10_000

export class ListingReadError extends Error {
  constructor(readonly status: number, readonly retryAfterMs: number | null) {
    super(String(status))
  }
}

/** Retry-After in seconds (the only form our routes send), as milliseconds; null when absent or unreadable. */
export function retryAfterMs(header: string | null): number | null {
  if (!header) return null
  const seconds = Number(header)
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null
}

export const firstDelay = (random: () => number = Math.random): number => Math.floor(random() * DEGRADED_FIRST_JITTER_MS)

export function retryDelay(error: unknown, random: () => number = Math.random): number {
  const server = error instanceof ListingReadError ? error.retryAfterMs : null
  if (server !== null) return Math.min(MAX_RETRY_AFTER_MS, server + Math.floor(random() * 500))
  return DEGRADED_RETRY_MS + Math.floor(random() * DEGRADED_RETRY_JITTER_MS)
}

const wait = (ms: number, signal: AbortSignal) =>
  ms <= 0
    ? Promise.resolve()
    : new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms)
        signal.addEventListener("abort", () => {
          clearTimeout(timer)
          reject(signal.reason ?? new Error("aborted"))
        }, { once: true })
      })

/** At most two reads: after a spread first delay, and once more after a failure. A 4xx other than 429 is not retried. */
export async function loadDegraded<T>(read: () => Promise<T>, signal: AbortSignal, random: () => number = Math.random): Promise<T> {
  await wait(firstDelay(random), signal)
  try {
    return await read()
  } catch (error) {
    if (signal.aborted) throw error
    if (error instanceof ListingReadError && error.status >= 400 && error.status < 500 && error.status !== 429) throw error
    await wait(retryDelay(error, random), signal)
    return read()
  }
}
