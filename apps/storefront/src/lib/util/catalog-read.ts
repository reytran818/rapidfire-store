/**
 * Bounded retry for the backend reads of a static catalog page (product, category, brand).
 *
 * Catalog pages are rendered on demand on their first visit and then stored. A cold or busy backend made that first
 * render wait with no limit and fail on the first error. Each attempt here has its own time limit inside the render's
 * one deadline, a failed attempt is tried once more after a short pause when time remains, and only a refusal (4xx
 * other than 408/429) is final at once. When every attempt fails the error is rethrown, so the page is NOT stored:
 * Next's static renderer rethrows it to the server error path, which answers with the branded pages/_error (503,
 * no-store) or, on the hosted preview, the platform's /500; the next visit renders again. Passing the signal to fetch also
 * keeps Next's request de-duplication from handing the retry the same failed promise.
 */

import { renderDeadline } from "@lib/util/render-deadline"
import { attemptTimeout, FETCH_FLOOR_MS } from "@lib/util/request-budget"

export type CatalogReadOptions = {
  /** Absolute time (ms) no attempt may pass. Defaults to the render deadline. */
  deadline?: number
  attempts?: number
  /** Time limit of one attempt. */
  timeoutMs?: number
  pauseMs?: number
}

/**
 * Defaults: 2 attempts of at most 8 s and a 250 ms pause, all inside the render's one deadline
 * (lib/util/render-deadline.ts): no attempt runs past it and a retry starts only with at least MIN_RETRY_MS left.
 */
export const CATALOG_READ_DEFAULTS = { attempts: 2, timeoutMs: 8000, pauseMs: 250 } as const
const MIN_RETRY_MS = 1000

function statusOf(error: unknown): number | null {
  const status = (error as { status?: unknown; response?: { status?: unknown } } | null)?.status
    ?? (error as { response?: { status?: unknown } } | null)?.response?.status
  return typeof status === "number" ? status : null
}

/** A refusal will not change on a retry; a timeout, a network error or a 5xx may. */
export function isRetryableReadError(error: unknown): boolean {
  const status = statusOf(error)
  if (status === null) return true
  return status >= 500 || status === 408 || status === 429
}

export async function readCatalog<T>(read: (signal: AbortSignal) => Promise<T>, options: CatalogReadOptions = {}): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? CATALOG_READ_DEFAULTS.attempts)
  const timeoutMs = options.timeoutMs ?? CATALOG_READ_DEFAULTS.timeoutMs
  const pauseMs = options.pauseMs ?? CATALOG_READ_DEFAULTS.pauseMs
  const deadline = options.deadline ?? renderDeadline()
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    if (i > 0) {
      if (deadline - Date.now() < MIN_RETRY_MS + pauseMs) break
      if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs))
    }
    const limit = Math.max(FETCH_FLOOR_MS, attemptTimeout(timeoutMs, deadline))
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error(`catalog read timed out after ${limit} ms`)), limit)
    try {
      // Race as well as abort: a reader that ignores the signal still cannot hold the page past the limit.
      const attemptRead = read(controller.signal)
      // The race settles at the time limit; the aborted read rejects afterwards. Handle it here so it is never an
      // unhandled rejection (the race already carries the outcome).
      attemptRead.catch(() => undefined)
      return await Promise.race([
        attemptRead,
        new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true })),
      ])
    } catch (error) {
      last = error
      if (!isRetryableReadError(error)) throw error
    } finally {
      clearTimeout(timer)
    }
  }
  throw last
}
