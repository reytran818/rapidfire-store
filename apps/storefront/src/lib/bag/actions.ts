"use client"

import * as cart from "@lib/data/cart"
import * as loyalty from "@lib/data/loyalty"
import { transferCart as transfer } from "@lib/data/customer"
import { syncCartReferral as syncReferral, applyReferralCode as applyReferral } from "@lib/data/affiliate"
import { track } from "./queue"

// Every client cart writer goes through the one settlement queue (lib/bag/queue.ts). Catalog routes import the narrow
// modules (queue, reorder, bundles) instead of this list, so these action stubs stay off catalog pages.
export { cartSettlement, setBagQuantity } from "./queue"
export { reorderAction } from "./reorder"
export { addBundleToBag, removeBundleFromBag } from "./bundles"
export const updateLineItem = track(cart.updateLineItem)
export const deleteLineItem = track(cart.deleteLineItem)
export const applyPromotions = track(cart.applyPromotions)
export const setShippingMethod = track(cart.setShippingMethod)
export const setPaymentMethodPricing = track(cart.setPaymentMethodPricing)
export const initiatePaymentSession = track(cart.initiatePaymentSession)
export const setAddresses = track(cart.setAddresses)
export const verifyCartAge = track(cart.verifyCartAge)
export const placeOrder = track(cart.placeOrder)
export const applyCartStoreCredit = track(loyalty.applyCartStoreCredit)
export const removeCartStoreCredit = track(loyalty.removeCartStoreCredit)
// This GET can repair a credit hold on the server, so it is also a cart writer.
export const getCartStoreCredit = track(loyalty.getCartStoreCredit)

export const transferCart = track(transfer)
export const syncCartReferral = track(syncReferral)
export const applyReferralCode = track(applyReferral)
