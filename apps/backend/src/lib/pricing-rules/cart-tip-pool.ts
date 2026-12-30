// A small, bounded, short-lived cache of the tip's candidate pool, one entry per sales channel and region, so a
// request is one cart read plus a lookup. Concurrent misses share one load; a failed load is never kept.

export const POOL_TTL_MS = 45_000
export const POOL_MAX_ENTRIES = 20

export function createPoolCache<T>(ttlMs = POOL_TTL_MS, maxEntries = POOL_MAX_ENTRIES, now: () => number = Date.now) {
  const entries = new Map<string, { at: number; value: Promise<T> }>()
  return {
    get(key: string, load: () => Promise<T>): Promise<T> {
      const hit = entries.get(key)
      if (hit && now() - hit.at < ttlMs) return hit.value
      entries.delete(key)
      const value = load()
      entries.set(key, { at: now(), value })
      value.catch(() => { if (entries.get(key)?.value === value) entries.delete(key) })
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value as string)
      return value
    },
    size: () => entries.size,
    clear: () => entries.clear(),
  }
}
