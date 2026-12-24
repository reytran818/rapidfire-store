/**
 * Region lookup for the middleware (Edge runtime: fetch only, no Node APIs).
 *
 * The middleware runs before every page. It used to fetch /store/regions with no time limit and THROW when the
 * backend answered an error, so a slow or cold backend turned the first visit of a page into a platform error
 * ("MIDDLEWARE_INVOCATION_FAILED", a bare 500) before the page could render anything. This lookup never throws:
 * each attempt has its own time limit, a failed attempt is tried once more, and when both fail the last good map
 * (or an empty one) is returned, so the middleware falls back to the default region and lets the page answer.
 */
import type { HttpTypes } from "@medusajs/types"
import { attemptTimeout, FETCH_FLOOR_MS } from "../util/request-budget"

export type RegionMap = Map<string, HttpTypes.StoreRegion>

export type RegionLookupOptions = {
  backendUrl: string
  publishableKey: string
  cacheId: string
  fetchImpl?: typeof fetch
  /** Time limit of one attempt (default 1.5 s). */
  timeoutMs?: number
  /** Absolute time (ms) no attempt may pass: the middleware's share of the request budget (lib/util/request-budget.ts). */
  deadline?: number
  attempts?: number
  /** Pause before a retry. */
  pauseMs?: number
  now?: () => number
}

const FRESH_MS = 3600 * 1000
/** After a failure, wait this long before asking the backend again (a burst of requests must not each wait). */
const FAILURE_BACKOFF_MS = 15_000

const state: { map: RegionMap; updated: number; failedAt: number } = { map: new Map(), updated: 0, failedAt: 0 }

export function resetRegionLookup() {
  state.map = new Map()
  state.updated = 0
  state.failedAt = 0
}

async function attempt(opts: RegionLookupOptions, timeoutMs: number): Promise<RegionMap | null> {
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${opts.backendUrl}/store/regions`, {
      method: "GET",
      headers: { "x-publishable-api-key": opts.publishableKey },
      next: { revalidate: 3600, tags: [`regions-${opts.cacheId}`] },
      cache: "force-cache",
      signal: AbortSignal.timeout(timeoutMs),
    } as RequestInit)
    if (!res.ok) return null
    const json = (await res.json()) as { regions?: HttpTypes.StoreRegion[] }
    if (!Array.isArray(json.regions)) return null
    const map: RegionMap = new Map()
    json.regions.forEach((region) => region.countries?.forEach((c) => map.set(c.iso_2 ?? "", region)))
    return map
  } catch {
    return null
  }
}

/** The country to region map. Never throws; may be empty when the backend cannot be reached and nothing is cached. */
export async function getRegionMap(opts: RegionLookupOptions): Promise<RegionMap> {
  const now = (opts.now ?? Date.now)()
  if (state.map.size > 0 && state.updated > now - FRESH_MS) return state.map
  if (state.failedAt > now - FAILURE_BACKOFF_MS) return state.map
  const attempts = Math.max(1, opts.attempts ?? 2)
  const clock = opts.now ?? Date.now
  for (let i = 0; i < attempts; i++) {
    if (i > 0 && (opts.pauseMs ?? 200) > 0) await new Promise((r) => setTimeout(r, opts.pauseMs ?? 200))
    const timeoutMs = attemptTimeout(opts.timeoutMs ?? 1500, opts.deadline, clock())
    if (opts.deadline !== undefined && timeoutMs < FETCH_FLOOR_MS && timeoutMs < (opts.timeoutMs ?? 1500)) break
    const map = await attempt(opts, timeoutMs)
    if (map) {
      state.map = map
      state.updated = (opts.now ?? Date.now)()
      state.failedAt = 0
      return map
    }
  }
  state.failedAt = (opts.now ?? Date.now)()
  return state.map
}
