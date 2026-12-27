"use client"

import { useRouter } from "next/navigation"
import { useCallback, useEffect, useRef, useTransition } from "react"

// Holds belong to a window, so one caller's completion cannot release another
// caller's queued or in-flight reconciliation.
const holds = new WeakMap<Window, Set<symbol>>()
export const routeRefreshPending = () => (holds.get(window)?.size ?? 0) > 0

// Counts route refreshes in this tab. The catalog shell is static, so a refresh no longer brings a new bag or new
// rails from the server: the shell state (lib/context/shell-context.tsx) and the recommendation rails watch this
// counter and reload their personal data from the no-store endpoints instead.
let refreshes = 0
const refreshListeners = new Set<() => void>()
export const routeRefreshCount = {
  get: () => refreshes,
  getServer: () => 0,
  subscribe: (listener: () => void) => {
    refreshListeners.add(listener)
    return () => { refreshListeners.delete(listener) }
  },
  bump: () => {
    refreshes += 1
    refreshListeners.forEach((listener) => listener())
  },
}

/** A sign-in without a new page: the header and the bag still show what was there before, so they are read again. */
export const reloadShellAfter = <Args extends unknown[], Result extends { state: string } | null>(signIn: (...args: Args) => Promise<Result>) =>
  async (...args: Args): Promise<Result> => {
    const result = await signIn(...args)
    if (result?.state === "success") routeRefreshCount.bump()
    return result
  }

export function holdRouteRefresh() {
  const tab = window
  let active = holds.get(tab)
  if (!active) {
    active = new Set()
    holds.set(tab, active)
  }
  const token = Symbol()
  active.add(token)
  const notify = () => tab.dispatchEvent(new CustomEvent("rf-route-refresh", { detail: active.size > 0 }))
  notify()
  return () => {
    if (active.delete(token)) notify()
  }
}

/** Acquire synchronously, before focus/visibility timers can run. Next keeps
 * the transition pending until the refreshed route has committed its props.
 */
export function useRouteRefresh() {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const release = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (!pending) {
      release.current?.()
      release.current = null
    }
  }, [pending])
  useEffect(() => () => {
    release.current?.()
    release.current = null
  }, [])
  return useCallback(() => {
    routeRefreshCount.bump()
    release.current ??= holdRouteRefresh()
    try {
      startTransition(() => router.refresh())
    } catch (error) {
      release.current?.()
      release.current = null
      throw error
    }
  }, [router, startTransition])
}
