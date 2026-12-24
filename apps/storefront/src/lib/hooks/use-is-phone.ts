"use client"

import { useSyncExternalStore } from "react"

const QUERY = "(max-width: 767.98px)"

const subscribe = (notify: () => void) => {
  const mql = window.matchMedia(QUERY)
  mql.addEventListener("change", notify)
  return () => mql.removeEventListener("change", notify)
}

/**
 * True below the 768px `small` step (phones): overlays become bottom sheets
 * there and centred modals above. False on the server and during hydration.
 */
export const useIsPhone = () =>
  useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => false
  )
