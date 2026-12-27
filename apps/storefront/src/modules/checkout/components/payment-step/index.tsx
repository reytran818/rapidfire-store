"use client"

import type { HttpTypes } from "@medusajs/types"
// The card kit's look. It stands here, with the page: a stylesheet that loads later brings its loader into the script of every page.
import "@modules/checkout/components/octopay-theme"
import dynamic from "next/dynamic"
import { Suspense, useEffect } from "react"

// Stripe, the crypto QR code and the card kit are heavy, and few shoppers come here: they load with this step only, as the one
// file "pay" (next.config.js never splits it: the loader on every page of the shop has to name each lazy file).
const Payment = dynamic(() => import(/* webpackChunkName: "pay" */ "./payment"))

/** Paying before there is an order: a crypto transfer or a card. Cash App and Main Store's own page never come here. */
export default function PaymentStep({ cart, hasContact = false }: { cart: HttpTypes.StoreCart; hasContact?: boolean }) {
  // The page keeps its address and its title, so the heading of the step says that something else is asked for now.
  useEffect(() => document.getElementById("checkout-payment-title")?.focus(), [])
  return (
    <Suspense fallback={<p role="status" className="text-body text-fg-muted">Loading the payment…</p>}>
      <Payment cart={cart} hasContact={hasContact} />
    </Suspense>
  )
}
