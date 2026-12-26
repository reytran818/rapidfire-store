"use client"

import { HTMLAttributes, useEffect, useRef } from "react"

/**
 * The bar at the bottom of an overlay (Add to cart, Checkout). It tells its dialog how much of the screen it takes, counted from
 * the bottom edge, so that messages stay above it. The dialog holds the number, not the page: one overlay can still be closing
 * while the next one opens. A bar that is not shown takes nothing. Not for the search panel: it hangs from the top edge.
 */
export default function OverlayBar(props: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const bar = ref.current
    const panel = bar?.closest<HTMLElement>("[data-rf-overlay]")
    const screen = panel?.parentElement
    const dialog = panel?.closest<HTMLElement>('[role="dialog"]')
    if (!bar || !panel || !screen || !dialog || typeof ResizeObserver === "undefined") return
    // Offsets, not the drawn position: a sheet is measured where it comes to rest, also while it moves.
    const measure = () => {
      let room = screen.clientHeight
      for (let part: HTMLElement | null = bar; part && part !== screen; part = part.offsetParent as HTMLElement | null) {
        room -= part.offsetTop
      }
      dialog.style.setProperty("--rf-overlay-bar-measured", `${bar.offsetHeight ? room : 0}px`)
    }
    measure()
    const observer = new ResizeObserver(measure)
    for (const part of [bar, panel, screen]) observer.observe(part)
    return () => {
      observer.disconnect()
      dialog.style.removeProperty("--rf-overlay-bar-measured")
    }
  }, [])
  return <div ref={ref} {...props} />
}
