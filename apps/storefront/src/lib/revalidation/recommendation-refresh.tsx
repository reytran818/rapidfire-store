"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { createContext, useContext, useEffect, useState, useRef } from "react"

import { routeRefreshPending } from "./route-refresh"

const RecommendationVersion = createContext("initial:0")

/**
 * A new server render changes `version` even when router.refresh() preserves
 * mounted client state. Focus and back/forward restores also invalidate rails,
 * including brief tab switches that do not trigger the bag's route refresh.
 */
export function RecommendationRefreshProvider({ version, children }: {
  version: string
  children: React.ReactNode
}) {
  const [resume, setResume] = useState(0)
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") setResume((value) => value + 1)
    }
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) refresh() }
    window.addEventListener("focus", refresh)
    window.addEventListener("pageshow", onShow)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      window.removeEventListener("focus", refresh)
      window.removeEventListener("pageshow", onShow)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [])
  return <RecommendationVersion.Provider value={`${version}:${resume}`}>{children}</RecommendationVersion.Provider>
}

export const useRecommendationVersion = () => useContext(RecommendationVersion)

/** One scheduler per mounted rail. Queued triggers share a request; a change
 * during a request invalidates its result and queues one current read afterwards.
 * Hidden windows keep only dirty state, including when mounted while hidden.
 */
export function useRecommendationRefresh(
  load: (current: () => boolean) => Promise<void>,
  clear: () => void,
  dependencies: readonly unknown[],
  subscribe?: (callback: () => void) => () => void
) {
  const version = useRecommendationVersion()
  const inputs = [subscribe, ...dependencies, version.slice(0, version.lastIndexOf(":"))]
  const requests = useRequestGeneration(inputs)
  const latest = useRef({ load, clear })
  latest.current = { load, clear }
  const scheduler = useRef<((changed?: boolean) => void) | null>(null)
  const previous = useRef<{ version: string; inputs: readonly unknown[] } | null>(null)

  useEffect(() => {
    previous.current = null
    const tab = window
    const page = document
    let disposed = false
    let dirty = false
    let running = false
    let routePending = routeRefreshPending()
    let timer: ReturnType<typeof setTimeout> | undefined
    const cancelTimer = () => {
      // An unset timer is a no-op; the Node/DOM overloads split that valid input.
      clearTimeout(timer!)
      timer = undefined
    }
    const schedule = () => {
      cancelTimer()
      if (disposed || !dirty || running || routePending || page.visibilityState !== "visible") return
      // Focus, visibility, storage and reconciled props can arrive in separate
      // tasks. Read the latest inputs after they settle, rather than per event.
      timer = setTimeout(() => void run(), 75)
    }
    const invalidate = (changed = true) => {
      if (disposed) return
      // Focus/visibility do not invalidate a read already in flight. Changes
      // to catalog props or browsing inputs do: never publish superseded facts.
      if (!changed && running && !dirty) return
      requests.invalidate()
      dirty = true
      latest.current.clear()
      schedule()
    }
    const run = async () => {
      timer = undefined
      if (disposed || running || routePending || page.visibilityState !== "visible") return
      dirty = false
      running = true
      const current = requests.begin()
      try {
        await latest.current.load(() => current() && page.visibilityState === "visible")
      } catch {
        // An unavailable rail stays empty rather than retaining old prices.
      } finally {
        running = false
        schedule()
      }
    }
    const resume = () => { if (page.visibilityState === "visible") invalidate(false) }
    const visibility = () => {
      if (page.visibilityState === "visible") resume()
      else invalidate()
    }
    const show = (event: PageTransitionEvent) => { if (event.persisted) resume() }
    const route = (event: Event) => {
      routePending = (event as CustomEvent<boolean>).detail
      if (routePending) invalidate()
      else schedule()
    }
    scheduler.current = invalidate
    const off = subscribe?.(() => invalidate())
    tab.addEventListener("focus", resume)
    tab.addEventListener("pageshow", show)
    tab.addEventListener("rf-route-refresh", route)
    page.addEventListener("visibilitychange", visibility)
    return () => {
      disposed = true
      requests.invalidate()
      cancelTimer()
      off?.()
      scheduler.current = null
      tab.removeEventListener("focus", resume)
      tab.removeEventListener("pageshow", show)
      tab.removeEventListener("rf-route-refresh", route)
      page.removeEventListener("visibilitychange", visibility)
    }
  }, [subscribe, requests])

  useEffect(() => {
    const before = previous.current
    const changed = !before || inputs.length !== before.inputs.length || inputs.some((value, index) => !Object.is(value, before.inputs[index]))
    if (before?.version === version && !changed) return
    previous.current = { version, inputs }
    scheduler.current?.(changed)
  })
}
