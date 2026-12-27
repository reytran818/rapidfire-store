"use client"

import { shopHistoryState } from "@lib/util/shop-history"
import { useCallback, useMemo } from "react"

/**
 * URL params that drive overlays, so links are shareable and the browser Back
 * button (and the Android back gesture) closes them.
 */
export const PRODUCT_PARAM = "product"
export const BAG_PARAM = "bag"
export const MENU_PARAM = "menu"
export const SEARCH_PARAM = "search"
export const ADDRESS_PARAM = "address"
export const FILTER_PARAM = "filters"

const OVERLAY_PARAMS = [
  PRODUCT_PARAM,
  BAG_PARAM,
  MENU_PARAM,
  SEARCH_PARAM,
  ADDRESS_PARAM,
  FILTER_PARAM,
]

// True while the open overlay was reached by a history push from this page, so
// closing can go back instead of stacking a duplicate entry.
let pushed = false
// The address (without overlay params) the push started from. A page that rewrites its own state while the overlay
// is open (the filter sheet commits filters and sort with replaceState) must not be undone by closing: going back
// would land on this old address and drop every choice made inside the overlay.
let pushedFrom: string | null = null
// Back/forward already left the pushed entry: nothing to go back from any more.
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    pushed = false
    pushedFrom = null
  })
}
export const consumePushedFlag = () => {
  const value = pushed
  pushed = false
  pushedFrom = null
  return value
}

/** The address without any overlay param, with the remaining params in a stable order. */
const pageAddress = (href: string): string => {
  const url = new URL(href)
  OVERLAY_PARAMS.forEach((p) => url.searchParams.delete(p))
  url.searchParams.sort()
  return `${url.pathname}?${url.searchParams.toString()}${url.hash}`
}

/**
 * Opens an overlay by editing the current URL with the History API (Next.js
 * syncs useSearchParams with it, and no server round trip happens). Only one
 * overlay is ever open: opening a second one swaps the first one's param with
 * a replace, so there is one history entry to go back from. That includes the
 * same overlay with another value: a product opened from the sheet of another
 * product (its "Customers also bought" rail) replaces it, so closing or Back
 * returns to the page, never to the previous product's view.
 */
export function useUrlOverlay() {
  const open = useCallback((param: string, value: string) => {
    const url = new URL(window.location.href)
    const swapping = OVERLAY_PARAMS.some((p) => url.searchParams.has(p))
    OVERLAY_PARAMS.forEach((p) => url.searchParams.delete(p))
    url.searchParams.set(param, value)
    const href = `${url.pathname}${url.search}${url.hash}`
    if (swapping) {
      window.history.replaceState(shopHistoryState(window), "", href)
    } else {
      pushed = true
      pushedFrom = pageAddress(window.location.href)
      window.history.pushState(shopHistoryState(window), "", href)
    }
  }, [])

  const close = useCallback((param: string) => {
    const from = pushedFrom
    const unchanged = from !== null && from === pageAddress(window.location.href)
    // The page changed its own state while the overlay was open: keep it (replace), so Back still reaches the
    // address from before the overlay and Forward the kept state.
    if (consumePushedFlag() && unchanged) {
      window.history.back()
      return
    }
    const url = new URL(window.location.href)
    url.searchParams.delete(param)
    window.history.replaceState(
      shopHistoryState(window),
      "",
      `${url.pathname}${url.search}${url.hash}`
    )
  }, [])

  // One object for good: it is part of what the cart tells its readers, and a new one would draw all of them again.
  return useMemo(() => ({ open, close }), [open, close])
}
