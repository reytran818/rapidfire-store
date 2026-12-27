"use client"

import { isStripeLike } from "@lib/util/payment-provider"
import type { HttpTypes } from "@medusajs/types"
import SkeletonCardDetails from "@modules/skeletons/components/skeleton-card-details"
import { PaymentElement } from "@stripe/react-stripe-js"
import { useContext, useState } from "react"
import ErrorMessage from "../error-message"
import PaymentButton from "../payment-button"
import PaymentWrapper from "../payment-wrapper"
import { StripeContext } from "../payment-wrapper/stripe-wrapper"

const CardDetails = () => {
  const ready = useContext(StripeContext)
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="grid gap-3">
      {ready ? (
        <PaymentElement
          options={{ layout: "accordion" }}
          onChange={() => setError(null)}
          // Without a handler a failed load leaves a blank space and says nothing.
          onLoadError={() => setError("Could not load the payment methods.")}
        />
      ) : (
        <SkeletonCardDetails />
      )}
      <ErrorMessage error={error} data-testid="payment-method-error-message" />
    </div>
  )
}

export default function Payment({ cart, hasContact }: { cart: HttpTypes.StoreCart; hasContact: boolean }) {
  return (
    <PaymentWrapper cart={cart}>
      <div className="grid gap-4">
        {isStripeLike(cart.payment_collection?.payment_sessions?.[0]?.provider_id) && <CardDetails />}
        <PaymentButton cart={cart} hasContact={hasContact} data-testid="submit-order-button" />
      </div>
    </PaymentWrapper>
  )
}
