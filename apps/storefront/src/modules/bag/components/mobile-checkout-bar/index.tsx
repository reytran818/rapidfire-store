"use client"

import { useBag } from "@lib/context/bag-context"
import {
  ADDRESS_PARAM, BAG_PARAM, FILTER_PARAM, MENU_PARAM, PRODUCT_PARAM, SEARCH_PARAM,
} from "@lib/hooks/use-url-overlay"
import { useMeasuredHeight } from "@lib/hooks/measure-height"
import { convertToLocale } from "@lib/util/money"
import { BagIcon } from "@modules/design"
import { usePathname } from "next/navigation"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { useSyncExternalStore } from "react"

const subscribe = () => () => {}
const clientSnapshot = () => true
const serverSnapshot = () => false

/** A phone mini-cart above the tabs. Prices come from the settled server cart. */
export default function MobileCheckoutBar() {
  const hydrated = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot)
  // Its real height feeds the page padding and the sticky footer offsets (--rf-bottom-lift).
  const measureCart = useMeasuredHeight<HTMLButtonElement>("--rf-mini-cart-measured")
  const bag = useBag()
  const pathname = usePathname()
  const search = useSearchParams()
  const overlayOpen = [
    ADDRESS_PARAM, BAG_PARAM, FILTER_PARAM, MENU_PARAM, PRODUCT_PARAM, SEARCH_PARAM,
  ].some((param) => search.has(param))
  const hidden = bag.count === 0 || bag.isOpen || overlayOpen || /\/(checkout|cart)(\/|$)/.test(pathname)

  if (!hydrated || hidden) return null
  const currency = bag.cart?.currency_code ?? "usd"
  // Every cart writer keeps amounts and counts unresolved until the uncached read.
  const total = bag.totalsSettled ? bag.cart?.total : null
  return (
    <button
      type="button"
      ref={measureCart}
      onClick={bag.openBag}
      aria-haspopup="dialog"
      aria-busy={!bag.totalsSettled || undefined}
      data-testid="mobile-checkout-bar"
      className="rf-mini-cart rf-cart-phone-bar fixed z-tabbar flex min-h-bottom-bar items-center gap-3 rounded-btn border border-hairline-strong bg-action px-3 text-left text-action-fg small:hidden"
    >
      <BagIcon size={22} className="shrink-0" />
      <span className="min-w-0 flex-1 whitespace-nowrap font-display text-body font-semibold">
        {bag.totalsSettled ? `${bag.count} ${bag.count === 1 ? "item" : "items"}` : "Updating cart"}
      </span>
      <span data-testid={typeof total === "number" ? "mobile-checkout-total" : undefined} className="shrink-0 whitespace-nowrap font-display text-body font-medium tabular-nums">
        {typeof total === "number"
          ? convertToLocale({ amount: total, currency_code: currency })
          : "Updating"}
      </span>
      <span className="shrink-0 whitespace-nowrap font-display text-body font-semibold">View cart</span>
    </button>
  )
}
