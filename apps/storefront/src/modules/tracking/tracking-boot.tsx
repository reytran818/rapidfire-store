"use client"

import { useAgeOk } from "@lib/hooks/use-age-ok"
import { setTrackingActive, track } from "@lib/tracking/track"
import type { TrackingConfig } from "@lib/tracking/types"
import dynamic from "next/dynamic"
import { usePathname } from "next/navigation"
import { useEffect } from "react"

// Nothing around the root layout catches an error: without the notice's file the page goes on without the notice.
const ConsentNotice = dynamic(() => import("./consent-notice").catch(() => ({ default: () => null })), { ssr: false })

// Only TRACKING_ENABLED starts anything: a pixel id alone is not a reason to run (the engine ignores ids while off).
const trackingOn = (c: TrackingConfig) => c.enabled

// Waits for the page to finish loading and the browser to be idle.
function afterFirstPaint(fn: () => void): () => void {
  let cancelled = false
  const run = () => {
    if (cancelled) return
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }
    if (w.requestIdleCallback) w.requestIdleCallback(() => !cancelled && fn(), { timeout: 4000 })
    else window.setTimeout(() => !cancelled && fn(), 1500)
  }
  if (document.readyState === "complete") run()
  else window.addEventListener("load", run, { once: true })
  return () => {
    cancelled = true
    window.removeEventListener("load", run)
  }
}

/**
 * Starts tracking. Renders nothing (except the notice at collection when
 * CONSENT_MODE=notice). Until the visitor passes the age gate nothing runs:
 * no cookie, no request, no script. After that, and after the page has loaded
 * and the browser is idle, the engine chunk loads (visitor id, batching,
 * FingerprintJS and the pixels are further chunks, each only if configured).
 * With no tracking variable set the whole thing is inert.
 */
export default function TrackingBoot({ config }: { config: TrackingConfig }) {
  const ageOk = useAgeOk()
  const pathname = usePathname()
  const on = trackingOn(config)
  useEffect(() => {
    // Events wait in memory until the engine starts; nothing is sent or stored before the age gate is passed.
    setTrackingActive(on)
  }, [on])

  useEffect(() => {
    if (!on || !ageOk) return
    return afterFirstPaint(() => {
      void import("@lib/tracking/engine").then((m) => m.startEngine(config))
    })
  }, [on, ageOk, config])

  useEffect(() => {
    // The mark of confirmAge(): passed on this page, maybe before the app had started, and not on an earlier page.
    const { dataset } = document.documentElement
    if (!on || !ageOk || dataset.agePassed === undefined) return
    delete dataset.agePassed
    track({ type: "age_gate", result: "passed" })
  }, [on, ageOk])

  useEffect(() => {
    if (on && ageOk) track({ type: "page_view", path: pathname })
  }, [on, ageOk, pathname])

  return config.consentMode === "notice" && ageOk && on ? <ConsentNotice /> : null
}
