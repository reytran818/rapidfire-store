"use client"

import { routeRefreshCount } from "@lib/revalidation/route-refresh"
import { useEffect, useRef } from "react"

/**
 * A bag created on the page the shopper is on was unknown to the shell when it loaded, so its shipping options are
 * missing: ask the shell once more when the bag opens (once per page load; unreadable options then just show no
 * progress line).
 */
export function useAskShellForOptions(isOpen: boolean, hasCart: boolean, optionCount: number) {
  const asked = useRef(false)
  useEffect(() => {
    if (!isOpen || !hasCart || optionCount > 0 || asked.current) return
    asked.current = true
    routeRefreshCount.bump()
  }, [isOpen, hasCart, optionCount])
}
