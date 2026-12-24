"use client"

import { usePathname } from "next/navigation"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { useEffect, useRef, useState } from "react"

/**
 * Thin top progress bar while a page navigation is in flight (spec 1.6:
 * 4px, dark, with a glow). It starts on an internal link click and ends when
 * the path or the (non-overlay) query changes. No library, a few lines.
 */
export default function RouteProgress() {
  const pathname = usePathname()
  const search = useSearchParams()
  const [state, setState] = useState<"idle" | "running" | "done">("idle")
  const timer = useRef<number | undefined>(undefined)

  // Strip overlay params so opening the bag or a product does not flash the bar.
  const key = (() => {
    const params = new URLSearchParams(search.toString())
    ;["product", "bag", "menu", "search", "address", "filters"].forEach((p) =>
      params.delete(p)
    )
    return `${pathname}?${params.toString()}`
  })()

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return
      const anchor = (event.target as Element | null)?.closest?.("a")
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download"))
        return
      const url = new URL(anchor.href, window.location.href)
      if (url.origin !== window.location.origin) return
      const params = (u: URL) => {
        const p = new URLSearchParams(u.search)
        ;["product", "bag", "menu", "search", "address", "filters"].forEach((x) =>
          p.delete(x)
        )
        return `${u.pathname}?${p.toString()}`
      }
      if (params(url) === params(new URL(window.location.href))) return
      window.clearTimeout(timer.current)
      setState("running")
    }
    document.addEventListener("click", onClick)
    return () => document.removeEventListener("click", onClick)
  }, [])

  useEffect(() => {
    setState((s) => (s === "running" ? "done" : s))
    timer.current = window.setTimeout(() => setState("idle"), 300)
    return () => window.clearTimeout(timer.current)
  }, [key])

  if (state === "idle") return null
  return (
    <div
      aria-hidden
      className="rf-progress"
      style={{
        transform: state === "running" ? "scaleX(0.7)" : "scaleX(1)",
        opacity: state === "done" ? 0 : 1,
        transition:
          state === "running"
            ? "transform var(--rf-dur-long) var(--rf-ease-enter)"
            : "transform var(--rf-dur-fast) var(--rf-ease-enter), opacity var(--rf-dur-base) var(--rf-dur-fast) var(--rf-ease-standard)",
      }}
    />
  )
}
