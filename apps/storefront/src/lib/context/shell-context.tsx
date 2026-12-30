"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { routeRefreshCount } from "@lib/revalidation/route-refresh"
import { RecommendationRefreshProvider } from "@lib/revalidation/recommendation-refresh"
import { afterShellFailure, BAG_HINT, bagHintPresent, NO_FAILURES } from "./shell-failure"
import type { RailsPayload, ShellPayload } from "./shell-types"
import { useParams, usePathname } from "next/navigation"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { createLiveContext } from "./live-context"

/**
 * The personal half of the page shell.
 *
 * The catalog HTML is one shared copy at the edge (no cookies, no bag, no sign-in state in it), so everything personal
 * arrives here after hydration from the no-store endpoints /api/shell (signed in?, bag, shipping options, stock of the
 * bag) and /api/shell/rails (signed-in "Buy again" and "For you"). Until the first answer `ready` is false and the bag
 * shows the copy it kept in localStorage; nothing here changes the size of a box that was already painted.
 *
 * It reloads when something asks the router to refresh (cart writes, the service worker saying a page changed, a long
 * hidden tab) and when the shopper moves to or from a page where sign-in state changes.
 */
export type ShellState = {
  ready: boolean
  /** A read failed in a way that no longer lets the bag copy in localStorage stand in for the real bag (shell-failure.ts). */
  unverified: boolean
  signedIn: boolean
  friendReceipt?: boolean
  customerHasCart: boolean
  cart: ShellPayload["cart"]
  shippingOptions: ShellPayload["shippingOptions"]
  stock: ShellPayload["stock"]
  /** null until loaded (or for guests). */
  rails: RailsPayload | null
  railsReady: boolean
}

const INITIAL: ShellState = {
  ready: false,
  unverified: false,
  signedIn: false,
  customerHasCart: true,
  cart: null,
  shippingOptions: [],
  stock: {},
  rails: null,
  railsReady: false,
}

const [ShellLive, useShellValue] = createLiveContext<ShellState>(INITIAL)
export const useShell = useShellValue

/** Hint for the NEXT page load: a signed-in browser reserves room for its personal rails before the data arrives. */
export const SIGNED_IN_HINT = "rf_si"
const writeHint = (signedIn: boolean, hasBag: boolean) => {
  try {
    const write = (name: string, on: boolean) => {
      document.cookie = `${name}=${on ? `1; Max-Age=${60 * 60 * 24 * 7}` : "; Max-Age=0"}; Path=/; SameSite=Lax${window.location.protocol === "https:" ? "; Secure" : ""}`
    }
    write(BAG_HINT, hasBag)
    write(SIGNED_IN_HINT, signedIn)
    document.documentElement.toggleAttribute("data-signed-in", signedIn)
  } catch {}
}

// Pages where the shopper signs in or out, or where a bag is created or consumed.
const SESSION_PATH = /\/(account|cart|checkout|order|verify-account)(\/|$)/

export function ShellProvider({ children }: { children: React.ReactNode }) {
  const { countryCode } = useParams() as { countryCode?: string }
  const pathname = usePathname()
  const refreshes = useSyncExternalStore(routeRefreshCount.subscribe, routeRefreshCount.get, routeRefreshCount.getServer)
  const [state, setState] = useState<ShellState>(INITIAL)
  const sessionPath = SESSION_PATH.test(pathname) ? pathname : null
  const firstLoad = useRef(true)
  // A failed read is tried again on its own (a first load included), whatever caused it: after 3, 6 and 12 s, then
  // whenever the shopper comes back to the tab or moves to another page. A retry is a route refresh (the
  // personal rails reload with it); what is shown is kept meanwhile.
  const retryTimer = useRef(0)
  const requests = useRequestGeneration([countryCode, refreshes, sessionPath])
  const failureRef = useRef(NO_FAILURES)

  // A signed-in browser still carrying the receipt may have hit a rate limit
  // during signup. Retry across the minute boundary, within the signup window.
  useEffect(() => {
    if (!state.signedIn || !state.friendReceipt) return
    let stopped = false
    let attempts = 0
    const retry = async () => {
      const done = await import("@lib/data/friends").then(m => m.bindFriend()).catch(() => false)
      if (!stopped && !done && ++attempts < 4) timer = window.setTimeout(retry, 61000)
    }
    let timer = window.setTimeout(retry, 5000)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [state.signedIn, state.friendReceipt])

  useEffect(() => { firstLoad.current = true }, [])
  useEffect(() => {
    window.clearTimeout(retryTimer.current)
    const first = firstLoad.current
    firstLoad.current = false
    const current = requests.begin()
    ;(async () => {
      try {
        const res = await fetch(`/api/shell?cc=${encodeURIComponent(countryCode ?? "us")}`, {
          cache: "no-store",
          credentials: "same-origin",
        })
        if (!res.ok) throw new Error("shell")
        const data = (await res.json()) as ShellPayload
        if (!current()) return
        writeHint(data.signedIn, data.cart !== null)
        failureRef.current = NO_FAILURES
        setState((s) => ({
          ...s,
          ...data,
          ready: true,
          unverified: false,
          rails: data.signedIn ? s.rails : null,
          railsReady: data.signedIn ? s.railsReady : true,
        }))
        if (data.signedIn) {
          const rails = await fetch("/api/shell/rails", { cache: "no-store", credentials: "same-origin" })
            .then((r) => (r.ok ? (r.json() as Promise<RailsPayload>) : null))
            .catch(() => null)
          if (current()) setState((s) => ({ ...s, rails, railsReady: true }))
        }
      } catch {
        // Offline or a failed read proves nothing about a page that was just opened: keep what is shown and let the next
        // refresh try again. A later or repeated failure hides the local bag copy (shell-failure.ts): on a shared
        // device it could belong to someone who has signed out.
        if (!current()) return
        const { next, unverified } = afterShellFailure(failureRef.current, first, bagHintPresent(document.cookie))
        failureRef.current = next
        if (next.failures < 4) retryTimer.current = window.setTimeout(routeRefreshCount.bump, 1500 << next.failures)
        if (unverified) setState((s) => (s.unverified ? s : { ...s, unverified: true }))
      }
    })()
    // The shared generation also invalidates replies after unmount.
  }, [sessionPath, refreshes, countryCode, requests])

  useEffect(() => {
    if (failureRef.current.failures > 0) routeRefreshCount.bump()
  }, [pathname])

  // Hidden tab coming back after a while: the bag may have changed elsewhere. Coming back sooner retries a failed read.
  useEffect(() => {
    let hiddenAt = 0
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now()
      else if ((hiddenAt && Date.now() - hiddenAt > 30_000) || failureRef.current.failures > 0) {
        hiddenAt = 0
        routeRefreshCount.bump()
      }
    }
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      window.clearTimeout(retryTimer.current)
    }
  }, [])

  return (
    <ShellLive value={state}>
      <RecommendationRefreshProvider version={`rf-reconcile:${refreshes}`}>{children}</RecommendationRefreshProvider>
    </ShellLive>
  )
}
