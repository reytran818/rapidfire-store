// Local product history only. Recommendation requests load with the optional rails.

/** Storage key; bump the suffix if the stored shape ever changes. */
export const RECENTLY_VIEWED_KEY = "rf:recently-viewed:v1"
export const MAX_RECENTLY_VIEWED = 24
/** Fired on `window` after this tab changes the list (the `storage` event covers other tabs). */
export const RECENTLY_VIEWED_EVENT = "rf:recently-viewed"

const PRODUCT_ID = /^[A-Za-z0-9_-]{3,80}$/
export const isProductId = (value: unknown): value is string =>
  typeof value === "string" && PRODUCT_ID.test(value)

/** localStorage, or null when unavailable (server render, private mode, blocked storage). */
function storage(): Storage | null {
  try {
    if (typeof window === "undefined") return null
    return window.localStorage ?? null
  } catch {
    return null
  }
}

/** Product ids, newest first. Always an array; malformed stored data reads as empty. */
export function readRecentlyViewed(): string[] {
  const store = storage()
  if (!store) return []
  try {
    const parsed: unknown = JSON.parse(store.getItem(RECENTLY_VIEWED_KEY) ?? "[]")
    if (!Array.isArray(parsed)) return []
    return Array.from(new Set(parsed.filter(isProductId))).slice(0, MAX_RECENTLY_VIEWED)
  } catch {
    return []
  }
}

function write(ids: string[]): string[] {
  const store = storage()
  if (store) {
    try {
      store.setItem(RECENTLY_VIEWED_KEY, JSON.stringify(ids))
      window.dispatchEvent(new Event(RECENTLY_VIEWED_EVENT))
    } catch {
      // Quota or blocked storage: the list just is not remembered.
    }
  }
  return ids
}

/** Records a product view (moves it to the front, keeps the newest 24). Returns the new list. */
export function recordRecentlyViewed(productId: string): string[] {
  if (!isProductId(productId)) return readRecentlyViewed()
  const next = [productId, ...readRecentlyViewed().filter((id) => id !== productId)]
  return write(next.slice(0, MAX_RECENTLY_VIEWED))
}

/** Calls `callback` when the list changes in this tab or another one. Returns the unsubscribe function. */
export function onRecentlyViewedChange(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {}
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === RECENTLY_VIEWED_KEY) callback()
  }
  window.addEventListener(RECENTLY_VIEWED_EVENT, callback)
  window.addEventListener("storage", onStorage)
  return () => {
    window.removeEventListener(RECENTLY_VIEWED_EVENT, callback)
    window.removeEventListener("storage", onStorage)
  }
}
