import { useLayoutEffect, useRef } from "react"

/**
 * Tells the page how tall the docked receipt is, so that toasts and notices sit above it (--rf-bottom-dock).
 * Several builders can be open and two receipts in sight: the docked one is the lower one, the last in the page.
 */
function publishHeight() {
  const docked = Array.from(document.querySelectorAll<HTMLElement>("[data-dock-fits][data-dock-visible]")).pop()
  if (docked) document.documentElement.style.setProperty("--rf-deal-receipt-measured", `${docked.offsetHeight}px`)
}

/** Each builder owns its receipt. Large type or an open keyboard can leave it in normal flow. */
export function useReceiptDock() {
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const receipt = ref.current
    if (!receipt || typeof ResizeObserver === "undefined" || typeof IntersectionObserver === "undefined") return
    const viewport = window.visualViewport
    const fit = () => {
      receipt.toggleAttribute("data-dock-fits", receipt.offsetHeight * 2 <= (viewport?.height ?? window.innerHeight))
      publishHeight()
    }
    const size = new ResizeObserver(fit)
    const visibility = new IntersectionObserver(([entry]) => {
      receipt.toggleAttribute("data-dock-visible", entry.intersectionRatio >= 0.98)
      publishHeight()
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
      // Its builder closes: another receipt can be the docked one now.
      receipt.removeAttribute("data-dock-visible")
      publishHeight()
    }
  }, [])
  return ref
}
