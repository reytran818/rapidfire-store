"use client"

import { useAgeOk } from "@lib/hooks/use-age-ok"
import { useEffect } from "react"

/**
 * Speculation Rules for repeat navigations (Chromium): prerender the likely
 * next pages (category tabs, brand and "see all" links) when the pointer
 * settles on them, and prefetch the other internal pages. Never the bag,
 * checkout, account, orders, payment returns or the API, and not the product
 * tiles: those open the product sheet in place (`data-no-speculation`), and
 * hover already warms the sheet's JSON.
 *
 * Skipped on Save-Data and on slow connections (the browser also holds
 * speculation back on battery saver and low memory). Injected after load so it
 * never competes with the first paint. Browsers without the API ignore it.
 */
const RULES = {
  prerender: [
    {
      where: {
        and: [
          { href_matches: ["/*/categories/*", "/*/brands", "/*/brands/*", "/*/store"] },
          { not: { selector_matches: "[data-no-speculation]" } },
        ],
      },
      eagerness: "moderate",
    },
  ],
  prefetch: [
    {
      where: {
        and: [
          { href_matches: "/*" },
          {
            not: {
              href_matches: [
                "/*/checkout*",
                "/*/cart*",
                "/*/account*",
                "/*/order/*",
                "/*/octopay/*",
                "/api/*",
              ],
            },
          },
          { not: { selector_matches: "[data-no-speculation], [target=_blank]" } },
        ],
      },
      eagerness: "moderate",
    },
  ],
}

export default function SpeculationRules() {
  const confirmed = useAgeOk()
  useEffect(() => {
    if (!confirmed) return
    if (!HTMLScriptElement.supports?.("speculationrules")) return
    const connection = (
      navigator as Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string }
      }
    ).connection
    if (connection?.saveData || /(^|-)2g$/.test(connection?.effectiveType ?? "")) return

    const script = document.createElement("script")
    const inject = () => {
      script.type = "speculationrules"
      script.textContent = JSON.stringify(RULES)
      document.head.appendChild(script)
    }
    const idle = (window as { requestIdleCallback?: (cb: () => void) => number })
      .requestIdleCallback
    const id = idle ? idle(inject) : window.setTimeout(inject, 1500)
    return () => {
      if (idle) window.cancelIdleCallback(id)
      else window.clearTimeout(id)
      script.remove()
    }
  }, [confirmed])
  return null
}
