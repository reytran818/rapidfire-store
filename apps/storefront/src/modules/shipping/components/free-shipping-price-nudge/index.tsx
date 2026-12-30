"use client"

import { useEffect, useState } from "react"

import { progressMessage, shippingProgress, tierAnnouncement } from "@lib/util/shipping-progress"
import { StoreCart, StoreCartShippingOption } from "@medusajs/types"
import { clx } from "@modules/common/components/ui"
import { CheckIcon } from "@modules/design"
import CartTipSlot from "@modules/shipping/components/cart-tip"

/** Shipping progress under the bag lines (bag sheet and bag page). Shows nothing when the options cannot be read. */
export default function ShippingPriceNudge({
  cart,
  shippingOptions,
}: {
  cart: StoreCart
  shippingOptions: StoreCartShippingOption[]
}) {
  const progress = cart
    ? shippingProgress({ itemTotal: cart.item_total, currencyCode: cart.currency_code, options: shippingOptions })
    : null
  const tierKey = progress?.tierKey ?? null
  const currency = cart?.currency_code ?? "usd"
  const [announce, setAnnounce] = useState("")
  const [seen, setSeen] = useState<string | null>(null)

  useEffect(() => {
    if (!tierKey || !progress) return
    // The first tier seen on mount is not news; announce only a later change.
    if (seen !== null && seen !== tierKey) setAnnounce(tierAnnouncement(progress, currency))
    if (seen !== tierKey) setSeen(tierKey)
  }, [tierKey]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!progress) return null

  return (
    <div className="rf-cart-shipping rounded-panel border border-hairline bg-panel px-4 py-3" data-testid="free-shipping-nudge">
      <p className="flex items-center gap-1.5 text-body font-semibold text-fg">
        {progress.kind === "free" && <CheckIcon size={16} />}
        {progressMessage(progress, currency)}
      </p>
      <div aria-hidden="true" className="relative mt-2 min-h-1.5 overflow-hidden rounded-btn bg-hairline">
        <div
          className={clx("absolute inset-0 w-full origin-left rounded-btn bg-action transition-transform duration-long ease-standard")}
          style={{ transform: `scaleX(${progress.fillPercent / 100})` }}
        />
      </div>
      {progress.kind !== "free" && <CartTipSlot cart={cart} gapCents={progress.remainingCents} />}
      <p role="status" aria-live="polite" className="sr-only">
        {announce}
      </p>
    </div>
  )
}
