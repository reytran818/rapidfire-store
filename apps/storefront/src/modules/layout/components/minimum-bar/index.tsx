"use client"

import { useBag } from "@lib/context/bag-context"
import { convertToLocale } from "@lib/util/money"

/**
 * "Your cart is under the minimum" bar above the header (spec 2.3): shown when
 * NEXT_PUBLIC_ORDER_MINIMUM > 0, the bag is not empty and the subtotal is
 * below it. 64px (56 on phones). Uses the original theme's warning orange.
 */
export default function MinimumBar() {
  const bag = useBag()
  if (!bag.belowMinimum) return null
  const currency = bag.cart?.currency_code ?? "usd"
  return (
    <div
      role="status"
      data-testid="minimum-bar"
      className="flex min-h-minimum-bar items-center justify-center bg-badge-flavors px-4 text-center text-note font-medium text-badge-fg rf-shell-label"
    >
      Your cart is under the{" "}
      {convertToLocale({ amount: bag.orderMinimum, currency_code: currency })}{" "}
      minimum.
    </div>
  )
}
