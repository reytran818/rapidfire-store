"use client"

import { useBag } from "@lib/context/bag-context"
import { useRouteRefresh } from "@lib/revalidation/route-refresh"
import { useEffect, useRef, useState } from "react"

// How long the page waits for the route read after a landed add before it shows the empty message after all.
const GIVE_UP_MS = 8_000

/**
 * The cart page is the server's read of the cart. An add still being saved (the badge already counts it), or a bag
 * whose settled cart holds lines this read did not see, would otherwise show "Your cart is empty". Then the page says it
 * is updating, reads the route once the bag is idle, and shows the empty message only if that read is still empty.
 */
export default function EmptyCartGate({ children }: { children: React.ReactNode }) {
  const { busy, cart } = useBag()
  const refreshRoute = useRouteRefresh()
  const lines = cart?.items?.length ?? 0
  const key = lines ? `${cart?.id}:${lines}` : null
  const refreshed = useRef<string | null>(null)
  const [asked, setAsked] = useState<string | null>(null)
  const [gaveUp, setGaveUp] = useState<string | null>(null)

  useEffect(() => {
    if (busy || !key || refreshed.current === key) return
    refreshed.current = key
    refreshRoute()
    setAsked(key)
  }, [busy, key, refreshRoute])
  useEffect(() => {
    if (!asked) return
    const timer = setTimeout(() => setGaveUp(asked), GIVE_UP_MS)
    return () => clearTimeout(timer)
  }, [asked])

  const waiting = busy || (key !== null && gaveUp !== key)
  if (!waiting) return <>{children}</>
  return (
    <div className="mx-auto flex min-h-96 max-w-lg flex-col items-start justify-center gap-4 py-8" data-testid="cart-updating-empty">
      <div role="status">
        <h1 className="rf-cart-title">Updating your cart...</h1>
      </div>
      <p className="text-prose text-fg-muted">Your items will show here in a moment.</p>
    </div>
  )
}
