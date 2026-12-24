"use client"

import { useMemo, useSyncExternalStore } from "react"

/**
 * The query string of the current URL, safe in statically rendered pages.
 *
 * Next's `useSearchParams()` makes a prerendered page give up its HTML up to the nearest Suspense boundary (the catalog
 * would reach the browser as a skeleton). The catalog pages are rendered once for everybody, so the server has no query
 * string to read: it renders the default view (empty query) and the browser switches to the real one right after
 * hydration. Overlays and filters write the URL with the History API (see use-url-overlay.ts, catalog-browser), which this
 * hook listens to, exactly as `useSearchParams()` does.
 */
const EVENT = "rf-urlchange"
let patched = false

function patchHistory() {
  if (patched || typeof window === "undefined") return
  patched = true
  for (const method of ["pushState", "replaceState"] as const) {
    const original = window.history[method]
    window.history[method] = function (this: History, ...args: Parameters<History["pushState"]>) {
      const result = original.apply(this, args)
      window.dispatchEvent(new Event(EVENT))
      return result
    }
  }
}

const subscribe = (notify: () => void) => {
  patchHistory()
  window.addEventListener("popstate", notify)
  window.addEventListener(EVENT, notify)
  return () => {
    window.removeEventListener("popstate", notify)
    window.removeEventListener(EVENT, notify)
  }
}

const useUrlSearch = () =>
  useSyncExternalStore(
    subscribe,
    () => window.location.search,
    () => ""
  )

/** Drop-in for `useSearchParams()` in the shell and the catalog. */
export function useStaticSearchParams(): URLSearchParams {
  const search = useUrlSearch()
  return useMemo(() => new URLSearchParams(search), [search])
}
