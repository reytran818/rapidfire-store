"use client"

import { dur, ease, prefersReducedMotion } from "@lib/motion/tokens"
import {
  supportsViewTransitions,
  viewTransition,
  type TransitionKind,
} from "@lib/motion/view-transition"
import { usePathname } from "next/navigation"
import { useEffect, useRef } from "react"

/** How deep a path is in the drill-down: tab roots are 1, a product is 2. */
export const depthOf = (pathname: string) => {
  const segments = pathname
    .replace(/^\/[a-z]{2}(?=\/|$)/, "")
    .split("/")
    .filter(Boolean)
  if (segments.length === 0) return 0
  if (segments[0] === "categories") return Math.max(1, segments.length - 1)
  if (segments[0] === "products") return 2
  return segments.length
}

const isPhone = () => window.matchMedia("(max-width: 767.98px)").matches

/**
 * Page transitions. Where the View Transitions API exists, a navigation
 * between two different paths runs inside one: on phones a drill-down slides
 * in from the right ("push") and Back slides it out ("pop"), between sibling
 * pages and on larger screens it cross-fades. The transition callback only
 * waits for the new route to commit (the path changes, which Next does as soon
 * as the route's loading skeleton is ready), at most one `slow` duration, so a
 * slow server can never hold the screen frozen. Without the API, the page
 * content fades in instead. Reduced motion: nothing.
 *
 * Overlays (product, bag, search ...) are URL params and not path changes, so
 * they never trigger this.
 */
export default function NavTransitions() {
  const pathname = usePathname()
  const current = useRef(pathname)
  const waiter = useRef<(() => void) | null>(null)
  const first = useRef(true)

  useEffect(() => {
    current.current = pathname
    waiter.current?.()
    waiter.current = null
    if (first.current) {
      first.current = false
      return
    }
    // No View Transitions: a short fade on the new page content.
    if (!supportsViewTransitions() && !prefersReducedMotion()) {
      document.getElementById("main-content")?.animate(
        [{ opacity: 0 }, { opacity: 1 }],
        { duration: dur("base"), easing: ease("enter") }
      )
    }
  }, [pathname])

  useEffect(() => {
    if (!supportsViewTransitions() || prefersReducedMotion()) return

    const start = (nextPath: string, popped: boolean) => {
      if (nextPath === current.current) return
      let kind: TransitionKind = "fade"
      if (isPhone()) {
        const next = depthOf(nextPath)
        const now = depthOf(current.current)
        kind = popped || next < now ? "pop" : next > now ? "push" : "fade"
      }
      void viewTransition(kind, () => {
        return new Promise<void>((resolve) => {
          waiter.current = resolve
          window.setTimeout(resolve, dur("slow"))
        })
      })
    }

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
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return
      // Product tiles are links for SEO and new tabs, but a plain click opens the
      // sheet in place (their own handler cancels the navigation): no page transition.
      if (anchor.hasAttribute("data-no-speculation")) return
      const url = new URL(anchor.href, window.location.href)
      if (url.origin !== window.location.origin) return
      start(url.pathname, false)
    }
    const onPop = () => start(window.location.pathname, true)

    // Capture phase: runs before Next's own click handler starts the navigation.
    document.addEventListener("click", onClick, true)
    window.addEventListener("popstate", onPop)
    return () => {
      document.removeEventListener("click", onClick, true)
      window.removeEventListener("popstate", onPop)
    }
  }, [])

  return null
}
