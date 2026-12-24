"use client"

import { clearBagSnapshot } from "@lib/bag/snapshot"
import { useEffect } from "react"

/**
 * The order confirmation page: the bag was just turned into this order, so the
 * device's copy of it (lib/bag/snapshot) goes too. The bag provider already
 * refuses to show a copy while the server reports no cart; this also keeps it
 * out of offline.html and away from the next visit.
 */
export default function ClearBagSnapshot() {
  useEffect(() => {
    clearBagSnapshot()
  }, [])
  return null
}
