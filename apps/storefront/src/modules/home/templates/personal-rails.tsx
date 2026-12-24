"use client"

import { useEffect, useState } from "react"
import { useNearViewport } from "@lib/hooks/use-near-viewport"

type Content = typeof import("./personal-rails-content").default

// Load these below-fold rails near the viewport, retaining the signed-in space reservation.
export default function PersonalRails() {
  const [ref, near] = useNearViewport()
  const [Rails, setRails] = useState<Content | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!near) return
    let live = true
    import("./personal-rails-content")
      .then((module) => {
        const content = module.default
        if (live) setRails(() => content)
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => { live = false }
  }, [near])

  if (Rails) return <Rails />
  if (failed) return null
  return <div ref={ref} data-testid="home-rails" data-rails-pending="" />
}
