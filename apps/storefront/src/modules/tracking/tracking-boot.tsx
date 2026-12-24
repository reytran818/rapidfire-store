"use client"

import { useAgeOk } from "@lib/hooks/use-age-ok"
import { setTrackingActive, track } from "@lib/tracking/track"
import type { TrackingConfig } from "@lib/tracking/types"
import { usePathname } from "next/navigation"
import { useEffect, useRef } from "react"
import ConsentNotice from "./consent-notice"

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
  // The gate state when this page started: a pass seen later is a pass made on this page.
  const gateAtStart = useRef<string | undefined>(undefined)
  useEffect(() => {
    gateAtStart.current = document.documentElement.dataset.ageGate ?? ""
  }, [])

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
    if (!on || !ageOk || gateAtStart.current === undefined || gateAtStart.current === "ok") return
    gateAtStart.current = "ok"
    track({ type: "age_gate", result: "passed" })
  }, [on, ageOk])

  useEffect(() => {
    if (on && ageOk) track({ type: "page_view", path: pathname })
  }, [on, ageOk, pathname])

  return config.consentMode === "notice" && ageOk && on ? <ConsentNotice /> : null
}
