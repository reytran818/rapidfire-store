import { useLayoutEffect, useRef } from "react"

/** Each builder owns its receipt. Large type or an open keyboard can leave it in normal flow. */
export function useReceiptDock() {
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const receipt = ref.current
    if (!receipt || typeof ResizeObserver === "undefined" || typeof IntersectionObserver === "undefined") return
    const viewport = window.visualViewport
    const fit = () => {
      receipt.toggleAttribute("data-dock-fits", receipt.offsetHeight * 2 <= (viewport?.height ?? window.innerHeight))
    }
    const size = new ResizeObserver(fit)
    const visibility = new IntersectionObserver(([entry]) => {
      receipt.toggleAttribute("data-dock-visible", entry.intersectionRatio >= 0.98)
    }, { threshold: [0, 0.98] })
    fit()
    size.observe(receipt)
    visibility.observe(receipt)
    window.addEventListener("resize", fit)
    viewport?.addEventListener("resize", fit)
    return () => {
      size.disconnect()
      visibility.disconnect()
      window.removeEventListener("resize", fit)
      viewport?.removeEventListener("resize", fit)
    }
  }, [])
  return ref
}
