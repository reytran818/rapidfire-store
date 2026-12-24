"use client"

import { useEffect } from "react"

// Error beacon: a few lines, no dependency, default OFF.
//
// Rendered by the root layout ONLY when the server env CLIENT_ERROR_REPORTING=true. It listens for uncaught errors
// and unhandled promise rejections, keeps the first few per page view, and sends each (message, stack, page path,
// script file and line, build id) with navigator.sendBeacon to the first-party /api/ce. Nothing is sent to a third
// party, no cookies or storage are read, the page address is sent without its query string, and the backend scrubs
// emails, tokens and long numbers again. It starts after the page has loaded and the browser is idle, so it never
// competes with first paint, and it does not run before the age gate is passed (the same rule the tracking code
// follows). A Sentry-compatible SDK would add roughly 20 to 30 kB gzipped to every route (tech-debt), which the
// 150 kB budget does not leave room for; if the owner wants one, point it at the same switch.
const MAX_PER_PAGE = 5

const send = (payload: Record<string, unknown>) => {
  try {
    const body = JSON.stringify({ ...payload, page: location.pathname, release: process.env.NEXT_PUBLIC_BUILD_ID })
    if (!navigator.sendBeacon?.("/api/ce", new Blob([body], { type: "application/json" }))) {
      void fetch("/api/ce", { method: "POST", body, keepalive: true, headers: { "content-type": "application/json" } })
    }
  } catch {
    // Reporting must never throw.
  }
}

export default function ErrorBeacon() {
  useEffect(() => {
    let sent = 0
    const start = () => {
      const onError = (e: ErrorEvent) => {
        if (sent++ >= MAX_PER_PAGE) return
        send({
          kind: "error",
          message: e.message,
          stack: e.error?.stack,
          source: e.filename,
          line: e.lineno,
          column: e.colno,
        })
      }
      const onRejection = (e: PromiseRejectionEvent) => {
        if (sent++ >= MAX_PER_PAGE) return
        const r = e.reason as { message?: string; stack?: string } | string | undefined
        send({
          kind: "unhandledrejection",
          message: typeof r === "string" ? r : r?.message || "Unhandled promise rejection",
          stack: typeof r === "object" ? r?.stack : undefined,
        })
      }
      window.addEventListener("error", onError)
      window.addEventListener("unhandledrejection", onRejection)
      return () => {
        window.removeEventListener("error", onError)
        window.removeEventListener("unhandledrejection", onRejection)
      }
    }
    let stop: (() => void) | undefined
    const run = () => {
      if (document.documentElement.dataset.ageGate === "pending") {
        // Wait for the age gate: check again shortly.
        const t = window.setInterval(() => {
          if (document.documentElement.dataset.ageGate !== "pending") {
            window.clearInterval(t)
            stop = start()
          }
        }, 1000)
        return () => window.clearInterval(t)
      }
      stop = start()
      return undefined
    }
    let cleanup: (() => void) | undefined
    const idle = () => {
      const w = window as Window & { requestIdleCallback?: (cb: () => void) => number }
      if (w.requestIdleCallback) w.requestIdleCallback(() => (cleanup = run()))
      else window.setTimeout(() => (cleanup = run()), 2000)
    }
    if (document.readyState === "complete") idle()
    else window.addEventListener("load", idle, { once: true })
    return () => {
      window.removeEventListener("load", idle)
      cleanup?.()
      stop?.()
    }
  }, [])
  return null
}
