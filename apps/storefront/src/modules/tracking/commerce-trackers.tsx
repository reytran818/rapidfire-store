"use client"

import { cartTrackItems, type CartLike } from "@lib/tracking/cart-items"
import { track } from "@lib/tracking/track"
import type { TrackItem } from "@lib/tracking/types"
import { useEffect } from "react"

// Reports checkout start and the finished order. Props are catalogue ids,
// titles, prices and totals only: never an address, email, name, phone or
// payment detail. Each is reported once per cart / order (remembered in the
// browser), so a refresh or a step change does not repeat it.

const seen = (key: string): boolean => {
  try {
    return window.sessionStorage.getItem(key) === "1"
  } catch {
    return false
  }
}
const remember = (key: string) => {
  try {
    window.sessionStorage.setItem(key, "1")
  } catch {
    // reported again next time, which the server and the pixels tolerate
  }
}

export function TrackCheckout({ cartId, items, value, currency }: { cartId: string; items: TrackItem[]; value: number; currency: string }) {
  useEffect(() => {
    const key = `rf:t-checkout:${cartId}`
    if (seen(key)) return
    track({ type: "begin_checkout", items, value, currency }, () => remember(key))
    // Once per cart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartId])
  return null
}

export function TrackPurchase({
  orderId,
  displayId,
  items,
  value,
  currency,
}: {
  orderId: string
  displayId?: number | string | null
  items: TrackItem[]
  value: number
  currency: string
}) {
  useEffect(() => {
    const key = `rf:t-purchase:${orderId}`
    const done = () => {
      // Remembered only once the engine has taken the event (not when tracking is off, or the
      // page was left before the engine started); localStorage because the confirmation page is
      // often reloaded or revisited from an email.
      try {
        window.localStorage.setItem(key, "1")
      } catch {
        remember(key)
      }
    }
    try {
      if (window.localStorage.getItem(key) === "1") return
    } catch {
      if (seen(key)) return
    }
    track({ type: "purchase", orderId, displayId, items, value, currency }, done)
    // Once per order.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId])
  return null
}

/** `view_cart` each time the cart is shown (the cart page, or the cart sheet when it opens). */
export function TrackViewCart({ cart, open = true }: { cart: CartLike | null | undefined; open?: boolean }) {
  const shown = !!(open && cart?.items?.length)
  useEffect(() => {
    if (!shown || !cart) return
    track({ type: "view_cart", items: cartTrackItems(cart), value: Number(cart.total ?? 0), currency: cart.currency_code ?? null })
    // Once per opening, not on every cart change while open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown])
  return null
}

/**
 * Checkout progress on its one screen: how far the shopper has come (`step`), the delivery option (add_shipping_info) and the
 * payment method (add_payment_info and payment_method). An option is ticked from the start, so the screen passes it once the
 * parts before it are done. Each is reported once per cart and value.
 */
export function TrackCheckoutProgress({
  cartId,
  items,
  value,
  currency,
  step,
  shippingOption,
  paymentProvider,
}: {
  cartId: string
  items: TrackItem[]
  value: number
  currency: string
  step: "address" | "age" | "payment" | "review"
  shippingOption: string | null
  paymentProvider: string | null
}) {
  useEffect(() => {
    const key = `rf:t-step:${cartId}:${step}`
    if (seen(key)) return
    track({ type: "checkout_step", step }, () => remember(key))
  }, [cartId, step])
  useEffect(() => {
    if (!shippingOption) return
    const key = `rf:t-ship:${cartId}:${shippingOption}`
    if (seen(key)) return
    track({ type: "add_shipping_info", option: shippingOption, items, value, currency }, () => remember(key))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartId, shippingOption])
  useEffect(() => {
    if (!paymentProvider || !/^pp_[a-z0-9_-]{1,60}$/.test(paymentProvider)) return
    const key = `rf:t-pay:${cartId}:${paymentProvider}`
    if (seen(key)) return
    track({ type: "payment_method", provider: paymentProvider })
    track({ type: "add_payment_info", provider: paymentProvider, items, value, currency }, () => remember(key))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartId, paymentProvider])
  return null
}
