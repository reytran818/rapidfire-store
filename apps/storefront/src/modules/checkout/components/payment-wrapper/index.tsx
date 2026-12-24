"use client"

// The `/pure` entry: the main `@stripe/stripe-js` entry injects https://js.stripe.com as an import side effect, which
// requested a third-party script on every checkout visit even with no card provider. Stripe.js is now requested only
// when a card (Stripe-like) session exists, a publishable key is configured AND the shopper reaches the payment or
// review step. The wrapper surrounds every checkout step, so a pending card session alone (for example a fresh load
// of ?step=address) must not start Stripe.
import { loadStripe } from "@stripe/stripe-js/pure"
import type { Stripe } from "@stripe/stripe-js"
import React from "react"
import { useSearchParams } from "next/navigation"
import StripeWrapper from "./stripe-wrapper"
import { HttpTypes } from "@medusajs/types"
import { isStripeLike } from "@lib/constants"

type PaymentWrapperProps = {
  cart: HttpTypes.StoreCart
  children: React.ReactNode
}

const stripeKeyOf = () =>
  process.env.NEXT_PUBLIC_STRIPE_KEY ||
  process.env.NEXT_PUBLIC_MEDUSA_PAYMENTS_PUBLISHABLE_KEY ||
  undefined

let stripePromise: Promise<Stripe | null> | null = null

/** The steps that show the card form (payment) or confirm it (review). */
const STRIPE_STEPS = new Set(["payment", "review"])

/** One Stripe.js load per page, started the first time a card session is shown on a step that needs it. */
function getStripePromise(stripeKey: string) {
  if (!stripePromise) {
    const medusaAccountId = process.env.NEXT_PUBLIC_MEDUSA_PAYMENTS_ACCOUNT_ID
    stripePromise = loadStripe(
      stripeKey,
      medusaAccountId ? { stripeAccount: medusaAccountId } : undefined
    )
  }
  return stripePromise
}

const PaymentWrapper: React.FC<PaymentWrapperProps> = ({ cart, children }) => {
  const paymentSession = cart.payment_collection?.payment_sessions?.find(
    (s) => s.status === "pending"
  )
  const stripeKey = stripeKeyOf()
  const step = useSearchParams().get("step")

  if (isStripeLike(paymentSession?.provider_id) && paymentSession && stripeKey) {
    // Before the payment or review step nothing is loaded: Elements gets `null`, which it accepts once as a
    // placeholder, so the checkout form below keeps its place in the tree when Stripe starts. Once loaded, the same
    // instance stays (moving back to an earlier step neither loads again nor tears down the card form).
    const loaded = stripePromise ?? (STRIPE_STEPS.has(step ?? "") ? getStripePromise(stripeKey) : null)
    return (
      <StripeWrapper
        paymentSession={paymentSession}
        stripeKey={stripeKey}
        stripePromise={loaded}
      >
        {children}
      </StripeWrapper>
    )
  }

  return <div>{children}</div>
}

export default PaymentWrapper
