"use client"

import { useBag } from "@lib/context/bag-context"
import { holdRouteRefresh, useRouteRefresh } from "@lib/revalidation/route-refresh"
import { useEffect, useRef } from "react"

const FRESH_THROTTLE_MS = 15_000

/** An open sheet or modal (not one hidden by CSS, like the age gate once accepted). */
const dialogOpen = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).some(
    (el) => el.getClientRects().length > 0
  )

const typing = () => {
  const active = document.activeElement
  return !!active && /^(input|textarea|select)$/i.test(active.tagName)
}

/**
 * Registers the service worker (production builds only; `?sw=1` forces it in
 * development) once the page has loaded, and keeps it informed:
 *  - `rf-personal`: whether this browser has a bag or a signed-in customer.
 *    The worker then stops serving cached catalog pages (their server-rendered
 *    bag and sign-in state would be stale) and goes network-first instead.
 *  - `rf-fresh` (DORMANT: no worker caller passes `report` today, so it is never sent): the worker refetched a page it had served from cache and the
 *    content changed (a price or stock moved): refresh the current page's data
 *    in place so what is on screen is never more than seconds behind.
 *  - `rf-fresh-query` (DORMANT, same reason): asked once on mount. A page served from the device is
 *    refreshed by the worker while it hydrates, so its `rf-fresh` can arrive
 *    before this listener exists and be lost; the worker remembers the outcome
 *    for this window and answers here.
 * A refresh that cannot run now (an open sheet or dialog, a focused field, the
 * hidden tab or the 15 s throttle) is queued and runs once, as soon as it can.
 */
export default function PwaRegister({ signedIn }: { signedIn: boolean }) {
  const refreshRoute = useRouteRefresh()
  const { count } = useBag()
  const personal = signedIn || count > 0
  const lastRefresh = useRef(0)
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return
    const enable =
      process.env.NODE_ENV === "production" ||
      new URLSearchParams(window.location.search).get("sw") === "1"
    if (!enable) return

    const register = () => {
      navigator.serviceWorker
        .register(
          `/sw.js?v=${process.env.NEXT_PUBLIC_BUILD_ID ?? "dev"}&img=${encodeURIComponent(process.env.NEXT_PUBLIC_IMAGE_HOSTS ?? "")}`,
          { scope: "/" }
        ).catch(() => {})
    }
    if (document.readyState === "complete") register()
    else window.addEventListener("load", register, { once: true })

    // ---- one queued refresh -------------------------------------------------
    let pending = false
    let releaseQueued: (() => void) | undefined
    let observer: MutationObserver | null = null
    let timer: number | undefined
    const stopWaiting = () => {
      observer?.disconnect()
      observer = null
      document.removeEventListener("focusout", onUnblock)
      window.clearTimeout(timer)
      timer = undefined
    }
    const run = () => {
      if (!pending || document.visibilityState !== "visible") return
      if (dialogOpen() || typing()) {
        // Wait for the dialog to leave the DOM (or be hidden) or the field to lose focus.
        if (!observer) {
          observer = new MutationObserver(onUnblock)
          // Sheets, modals and the age gate leave the DOM when they close.
          observer.observe(document.body, { childList: true, subtree: true })
          observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["data-age-gate"],
          })
          document.addEventListener("focusout", onUnblock)
        }
        return
      }
      const wait = FRESH_THROTTLE_MS - (Date.now() - lastRefresh.current)
      if (wait > 0) {
        stopWaiting()
        timer = window.setTimeout(run, wait)
        return
      }
      pending = false
      stopWaiting()
      lastRefresh.current = Date.now()
      refreshRoute()
      releaseQueued?.()
      releaseQueued = undefined
    }
    // Batched to one check per task; focusout fires before focus moves on, so
    // the check also has to wait until the new target is known.
    let scheduled = false
    let unblockTimer: number | undefined
    function onUnblock() {
      if (scheduled) return
      scheduled = true
      unblockTimer = window.setTimeout(() => {
        scheduled = false
        unblockTimer = undefined
        run()
      }, 0)
    }
    const requestRefresh = (url: string | null | undefined) => {
      const here = window.location.pathname + window.location.search
      if (!url || (url !== here && url !== window.location.pathname)) return
      pending = true
      // Hold rails during the visibility, dialog or throttle wait as well as
      // the transition, so returning tabs do not read twice for this update.
      releaseQueued ??= holdRouteRefresh()
      onUnblock()
    }

    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null
      if (data?.type === "rf-fresh") requestRefresh(data.url)
      // A new worker asks every open catalog page whether its script ran; one that is silent is reloaded.
      if (data?.type === "rf-ping") event.ports[0]?.postMessage(1)
    }
    navigator.serviceWorker.addEventListener("message", onMessage)
    document.addEventListener("visibilitychange", onUnblock)

    // Was this page served from the device, and is the server's copy newer?
    const controller = navigator.serviceWorker.controller
    let channel: MessageChannel | null = null
    if (controller) {
      channel = new MessageChannel()
      channel.port1.onmessage = (event: MessageEvent) => {
        const data = event.data as { type?: string; url?: string | null } | null
        if (data?.type === "rf-fresh-answer") requestRefresh(data.url)
        channel?.port1.close()
      }
      controller.postMessage({ type: "rf-fresh-query" }, [channel.port2])
    }

    return () => {
      navigator.serviceWorker.removeEventListener("message", onMessage)
      document.removeEventListener("visibilitychange", onUnblock)
      channel?.port1.close()
      pending = false
      releaseQueued?.()
      window.clearTimeout(unblockTimer)
      stopWaiting()
    }
  }, [refreshRoute])

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return
    const send = () =>
      navigator.serviceWorker.controller?.postMessage({
        type: "rf-personal",
        value: personal,
      })
    send()
    navigator.serviceWorker.addEventListener("controllerchange", send)
    // A worker that was still installing when the page loaded.
    navigator.serviceWorker.ready.then(send).catch(() => {})
    return () => navigator.serviceWorker.removeEventListener("controllerchange", send)
  }, [personal])

  return null
}
