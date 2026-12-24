"use client"

import { useSyncExternalStore } from "react"

const subscribe = (notify: () => void) => {
  const observer = new MutationObserver(notify)
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-age-gate"],
  })
  return () => observer.disconnect()
}

/** True once the visitor has passed the age gate (html[data-age-gate="ok"]). */
export const useAgeOk = () =>
  useSyncExternalStore(
    subscribe,
    () => document.documentElement.dataset.ageGate === "ok",
    () => false
  )
