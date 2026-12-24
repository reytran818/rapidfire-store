/**
 * A small per-process memo with a time limit, a size cap and an explicit `clear`. It holds the promise, so concurrent
 * callers share one build, and drops a promise that rejected. Used only by `/api/catalog` (never by page renders or
 * the edge purge list) and cleared by the revalidation webhook, so it cannot outlive a catalog change.
 */
export type TtlMemo<T> = {
  get: (key: string, build: () => Promise<T>, now?: number) => Promise<T>
  clear: () => void
  size: () => number
}

export const createTtlMemo = <T>(ttlMs: number, maxKeys = 64): TtlMemo<T> => {
  const entries = new Map<string, { at: number; value: Promise<T> }>()
  return {
    get(key, build, now = Date.now()) {
      const hit = entries.get(key)
      if (hit && now - hit.at < ttlMs) return hit.value
      const value = build()
      const entry = { at: now, value }
      entries.set(key, entry)
      // Only forget it if it is still this entry (a clear or a newer build may have replaced it).
      value.catch(() => {
        if (entries.get(key) === entry) entries.delete(key)
      })
      if (entries.size > maxKeys) entries.delete(entries.keys().next().value as string)
      return value
    },
    clear: () => entries.clear(),
    size: () => entries.size,
  }
}
