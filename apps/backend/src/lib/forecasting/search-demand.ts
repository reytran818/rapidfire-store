import { LOW_RESULT_HITS, MAX_SEARCH_SOURCE_HASHES } from "./config"
import { hashSearchSource } from "./search-text"
import { dayKey } from "./engine"
import { forecastingService, type ForecastingService } from "./store"

// Search demand: what shoppers looked for and could not find (zero results)
// or barely found (LOW_RESULT_HITS or fewer). It is a lost-demand signal for
// buying, shown on the Buying page and in the weekly brief.
//
// Interface for the search lane (call it after a store search has run):
//
//   import { recordSearchDemand } from "../../lib/forecasting/search-demand"
//   recordSearchDemand(query, hitCount, req.scope, undefined, clientIp)
//
// The last argument (the shopper's IP or session id) is optional. It is stored
// only as a short keyed hash, to tell whether a query came from 2+ different
// sources: staff email and AI facts include search text only then (see
// safeSearchText and MIN_SEARCH_SOURCES). Without it a query is counted but
// never shown outside the admin counts.
//
// It returns immediately and never throws: counts are buffered in memory and
// written at most every FLUSH_MS per process (and on demand by flushSearchDemand).
// Only zero/low-result searches are kept. Queries are normalised (lowercase,
// trimmed, whitespace collapsed, max 80 chars); queries that look like an
// email address, a phone number or a long digit string are dropped, so no
// personal data is stored.

export { hashSearchSource, safeSearchText } from "./search-text"

type Scope = { resolve<T = unknown>(key: string): T }

export const FLUSH_MS = 30_000
const MAX_BUFFERED_KEYS = 2000
const MAX_QUERY_LENGTH = 80

type Counter = { day: string; query: string; searches: number; zero: number; low: number; last: number; sources: Set<string> }

const buffer = new Map<string, Counter>()
let timer: ReturnType<typeof setTimeout> | null = null
let lastScope: Scope | null = null

/** Normalised query, or null when it must not be stored. */
export function normaliseSearchQuery(raw: string): string | null {
  if (typeof raw !== "string") return null
  const q = raw.toLowerCase().replace(/\s+/g, " ").trim().slice(0, MAX_QUERY_LENGTH)
  if (q.length < 2) return null
  if (q.includes("@")) return null
  if (/\d[\d\s().-]{6,}\d/.test(q)) return null
  return q
}

/**
 * Records one search. Synchronous, never throws. `hitCount` is the number of
 * products the search returned.
 */
export function recordSearchDemand(
  query: string,
  hitCount: number,
  scope?: Scope,
  now: number = Date.now(),
  source?: string | null
): void {
  try {
    const hits = Number.isFinite(hitCount) ? Math.max(0, Math.floor(hitCount)) : 0
    if (hits > LOW_RESULT_HITS) return
    const q = normaliseSearchQuery(query)
    if (!q) return
    const day = dayKey(now)
    const key = `${day}\u0000${q}`
    const hash = typeof source === "string" && source.trim() ? hashSearchSource(source) : null
    const c = buffer.get(key)
    if (c) {
      if (hash && c.sources.size < MAX_SEARCH_SOURCE_HASHES) c.sources.add(hash)
      c.searches++
      if (hits === 0) c.zero++
      else c.low++
      c.last = hits
    } else {
      if (buffer.size >= MAX_BUFFERED_KEYS) return
      buffer.set(key, { day, query: q, searches: 1, zero: hits === 0 ? 1 : 0, low: hits === 0 ? 0 : 1, last: hits, sources: new Set(hash ? [hash] : []) })
    }
    if (scope) lastScope = scope
    if (!timer && lastScope) {
      timer = setTimeout(() => {
        timer = null
        const s = lastScope
        if (s) void flushSearchDemand(s).catch(() => undefined)
      }, FLUSH_MS)
      timer.unref?.()
    }
  } catch {
    // A demand signal must never break a search.
  }
}

/** Writes buffered counts (adds to existing rows for the same day and query). Returns rows written. */
export async function flushSearchDemand(scope: Scope, service?: ForecastingService): Promise<number> {
  if (buffer.size === 0) return 0
  const pending = [...buffer.values()]
  buffer.clear()
  const svc = service ?? forecastingService(scope)
  let written = 0
  for (const c of pending) {
    try {
      const [row] = await svc.listSearchDemands({ day: c.day, query: c.query }, { take: 1 })
      if (row) {
        await svc.updateSearchDemands({
          id: row.id,
          searches: Number(row.searches ?? 0) + c.searches,
          zero_result: Number(row.zero_result ?? 0) + c.zero,
          low_result: Number(row.low_result ?? 0) + c.low,
          last_hit_count: c.last,
          source_hashes: mergeSources(row.source_hashes, c.sources),
        })
      } else {
        await svc.createSearchDemands({
          day: c.day,
          query: c.query,
          searches: c.searches,
          zero_result: c.zero,
          low_result: c.low,
          last_hit_count: c.last,
          source_hashes: mergeSources([], c.sources),
        })
      }
      written++
    } catch {
      // Dropped: losing a few demand counts is better than failing a search.
    }
  }
  return written
}

function mergeSources(existing: unknown, add: Set<string>): string[] {
  const merged = new Set<string>(Array.isArray(existing) ? existing.filter((x): x is string => typeof x === "string") : [])
  for (const h of add) if (merged.size < MAX_SEARCH_SOURCE_HASHES) merged.add(h)
  return [...merged]
}

/** Test hook. */
export function resetSearchDemandBuffer() {
  buffer.clear()
  if (timer) clearTimeout(timer)
  timer = null
  lastScope = null
}

export function bufferedSearchDemand(): Counter[] {
  return [...buffer.values()].map((c) => ({ ...c, sources: new Set(c.sources) }))
}
