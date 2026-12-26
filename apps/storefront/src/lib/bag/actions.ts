"use client"

import * as cart from "@lib/data/cart"
import * as delivery from "@lib/data/delivery"
import * as loyalty from "@lib/data/loyalty"
import { transferCart as transfer } from "@lib/data/customer"
import { syncCartReferral as syncReferral, applyReferralCode as applyReferral } from "@lib/data/affiliate"
import { unstable_rethrow } from "next/navigation"
import { cartSettlement, track } from "./queue"
import { clearBagSnapshot } from "./snapshot"

// Every client cart writer goes through the one settlement queue (lib/bag/queue.ts). Catalog routes import the narrow
// modules (queue, reorder, bundles) instead of this list, so these action stubs stay off catalog pages.
export { cartSettlement, setBagQuantity } from "./queue"
export { reorderAction } from "./reorder"
export { addBundleToBag, removeBundleFromBag } from "./bundles"
export const updateLineItem = track(cart.updateLineItem)
export const deleteLineItem = track(cart.deleteLineItem)
export const applyPromotions = track(cart.applyPromotions)
export const setPaymentMethodPricing = track(cart.setPaymentMethodPricing)
export const selectDeliveryWindow = track(delivery.selectDeliveryWindow)

/**
 * A placed order answers with the way to its page. The cart is done then: it is forgotten here, so nothing of it shows on the next
 * page, and it is not read once more. That read could only hold the order's page back, because Next runs one server action at a time.
 */
const ordering = <Answer>(action: () => Promise<Answer>) => () => {
  const answer = action()
  answer.catch((error) => {
    try {
      unstable_rethrow(error)
    } catch {
      cartSettlement.reset()
      clearBagSnapshot()
    }
  })
  return answer
}
export const placeOrder = (cartId?: string) => cartSettlement.mutate(ordering(() => cart.placeOrder(cartId)))
// Checkout acts on the answer itself, not on the cart read that follows it.
export const saveCheckout = (input: cart.CheckoutInput, onResult: (result: cart.SaveCheckoutResult) => void) =>
  cartSettlement.mutate(() => cart.saveCheckout(input), { onResult })
export const submitCheckout = (
  input: Parameters<typeof cart.submitCheckout>[0],
  onResult: (result: Awaited<ReturnType<typeof cart.submitCheckout>>) => void
) => cartSettlement.mutate(ordering(() => cart.submitCheckout(input)), { onResult })
// A paid cart is done, so this check takes its cookie away.
export const checkMainStoreOrder = (countryCode: string, onResult: (state: Awaited<ReturnType<typeof cart.checkMainStoreOrder>>) => void) =>
  cartSettlement.mutate(() => cart.checkMainStoreOrder(countryCode), { onResult })
export const applyCartStoreCredit = track(loyalty.applyCartStoreCredit)
export const removeCartStoreCredit = track(loyalty.removeCartStoreCredit)
// This GET can repair a credit hold on the server, so it is also a cart writer.
export const getCartStoreCredit = track(loyalty.getCartStoreCredit)

export const transferCart = track(transfer)
export const syncCartReferral = track(syncReferral)
export const applyReferralCode = track(applyReferral)
