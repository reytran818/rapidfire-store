"use client"

import { createIntentLoader } from "@lib/performance/intent-loader"
import { PRODUCT_PARAM, useUrlOverlay } from "@lib/hooks/use-url-overlay"
import { morphToProduct } from "@lib/motion/view-transition"
import { useParams } from "next/navigation"
import { MouseEvent, useCallback } from "react"

const productCache = createIntentLoader(() => import("@lib/data/product-cache"))
const prefetchProduct = (handle: string, countryCode: string) => {
  void productCache.load().then((cache) => cache.prefetchProduct(handle, countryCode)).catch(() => {})
}

export { PRODUCT_PARAM }

/**
 * Opens the product sheet/modal by adding ?product=<handle> to the current URL
 * (shareable, and the browser back button closes it). Pass the tile's photo
 * element as `source` and, where View Transitions are supported, the photo
 * morphs into the product view's photo; otherwise it just opens.
 */
export function useOpenProduct() {
  const { open } = useUrlOverlay()
  const { countryCode } = useParams() as { countryCode: string }
  const openProduct = useCallback(
    (handle: string, source?: HTMLElement | null) => {
      prefetchProduct(handle, countryCode)
      morphToProduct(source ?? null, () => open(PRODUCT_PARAM, handle))
    },
    [open, countryCode]
  )
  /** Warm the product cache on hover, focus and touch so the sheet opens instantly. */
  const warm = useCallback(
    (handle: string) => prefetchProduct(handle, countryCode),
    [countryCode]
  )
  return Object.assign(openProduct, { warm })
}

/** True for clicks the browser should handle itself (new tab, new window...). */
export const isModifiedClick = (event: MouseEvent) =>
  event.metaKey ||
  event.ctrlKey ||
  event.shiftKey ||
  event.altKey ||
  event.button !== 0
