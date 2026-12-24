"use client"

import { useEffect, useRef } from "react"

/**
 * Home page only. The header floats transparent over the hero picture (white ink); once the hero has scrolled up under
 * the header (no part of it is left below the header's bottom edge), it turns solid (page colour, normal ink). Only
 * colours change, so nothing moves: the header is fixed in both states and the hero already runs underneath it. The
 * state lives on <html data-hero-header>, which CSS reads (globals.css, "Header over the home hero"); without JavaScript
 * the header simply stays transparent, which is the right state at the top of the page.
 *
 * The whole hero is observed, not a marker inside it: "some of the hero is still below the header" is true or false at
 * every scroll position, so a jump (End key, scrollbar drag, scroll restore on reload or back) always changes the answer
 * and fires, on a window shorter than the hero as well. The observed area starts at the header's measured bottom edge, so
 * the order minimum bar, the safe area and the shopper's text size are all counted; it is measured again when the
 * header's size changes.
 */
export default function HeroHeaderState() {
  const marker = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const hero = marker.current?.parentElement
    const header = document.querySelector<HTMLElement>('[data-testid="site-header"]')
    const root = document.documentElement
    if (!hero) return
    let observer: IntersectionObserver | null = null
    const watch = () => {
      observer?.disconnect()
      const bottom = Math.ceil(header?.getBoundingClientRect().bottom ?? 0)
      observer = new IntersectionObserver(
        ([entry]) => {
          root.dataset.heroHeader = entry.isIntersecting ? "over" : "solid"
        },
        { rootMargin: `-${bottom}px 0px 0px 0px`, threshold: 0 }
      )
      observer.observe(hero)
    }
    watch()
    const resize = header ? new ResizeObserver(watch) : null
    if (header) resize?.observe(header)
    return () => {
      observer?.disconnect()
      resize?.disconnect()
      delete root.dataset.heroHeader
    }
  }, [])

  // Only a handle on the hero (its parent, which is position: relative).
  return <div ref={marker} aria-hidden hidden />
}
