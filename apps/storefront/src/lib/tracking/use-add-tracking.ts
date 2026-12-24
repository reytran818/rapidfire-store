"use client"

import type { HttpTypes } from "@medusajs/types"
import { useCallback, useEffect, useRef } from "react"
import { track } from "./track"
import type { TrackItem } from "./types"

const WAIT_FOR_CART_MS = 5000

/**
 * Reports bag quantity changes: every change as a first-party `quantity_change`, a lower quantity as
 * `remove_from_cart`, and additions as below.
 *
 * Bag additions: The bag adds optimistically and the server cart
 * reaches the page a moment later, so `noteAdded` remembers the variant and
 * the effect reports it once its line (with the charged price and product id)
 * is in the cart; after 5 s it reports with the ids it has. Only catalogue
 * facts are read from the cart: ids, product title, unit price, quantity.
 */
export function useAddTracking(cart: HttpTypes.StoreCart | null) {
  const latest = useRef(cart)
  latest.current = cart
  const pending = useRef(new Map<string, { qty: number; at: number }>())
  const timer = useRef<number | undefined>(undefined)

  const flush = useCallback((force: boolean) => {
    const current = latest.current
    const items: TrackItem[] = []
    for (const [variantId, { qty, at }] of Array.from(pending.current)) {
      const line = current?.items?.find((l) => l.variant_id === variantId)
      if (!line && !force && Date.now() - at < WAIT_FOR_CART_MS) continue
      pending.current.delete(variantId)
      items.push({
        productId: line?.product_id ?? null,
        variantId,
        title: line?.product_title ?? line?.title ?? null,
        price: line?.unit_price ?? null,
        quantity: qty,
      })
    }
    if (items.length > 0) track({ type: "add_to_cart", items, currency: current?.currency_code ?? null })
  }, [])

  useEffect(() => {
    if (pending.current.size > 0) flush(false)
  }, [cart, flush])

  useEffect(() => () => window.clearTimeout(timer.current), [])

  return useCallback(
    (variantId: string, quantity: number) => {
      if (quantity === 0) return
      // A lower quantity is reported at once with what the cart knew about the line (the line may be gone).
      const line = latest.current?.items?.find((l) => l.variant_id === variantId)
      track({ type: "quantity_change", direction: quantity > 0 ? "up" : "down", variantId, productId: line?.product_id ?? null })
      if (quantity < 0) {
        const item = { productId: line?.product_id ?? null, variantId, title: line?.product_title ?? line?.title ?? null, price: line?.unit_price ?? null, quantity: -quantity }
        track({ type: "remove_from_cart", items: [item], currency: latest.current?.currency_code ?? null })
        return
      }
      const entry = pending.current.get(variantId)
      pending.current.set(variantId, { qty: (entry?.qty ?? 0) + quantity, at: entry?.at ?? Date.now() })
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => flush(true), WAIT_FOR_CART_MS + 200)
    },
    [flush]
  )
}
