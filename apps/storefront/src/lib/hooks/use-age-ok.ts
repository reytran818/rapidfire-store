"use client"

import { useSyncExternalStore } from "react"

// One observer for the whole page, including long lists of links.
const listeners = new Set<() => void>()
let observer: MutationObserver | undefined
const subscribe = (notify: () => void) => {
  listeners.add(notify)
  if (!observer) {
    observer = new MutationObserver(() => listeners.forEach((update) => update()))
    observer.observe(document.documentElement, { attributeFilter: ["data-age-gate"] })
  }
  return () => {
    listeners.delete(notify)
    if (!listeners.size) {
      observer?.disconnect()
      observer = undefined
    }
  }
}

/** True once the visitor has passed the age gate (html[data-age-gate="ok"]). */
export const useAgeOk = () =>
  useSyncExternalStore(
    subscribe,
    () => document.documentElement.dataset.ageGate === "ok",
    () => false
  )
