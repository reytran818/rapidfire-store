"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { isCrypto, isOctoPayProvider, isStripeLike } from "@lib/constants"
import { isCryptoSessionVerified } from "@lib/data/cart"
import { HttpTypes } from "@medusajs/types"
import CryptoPayment from "@modules/checkout/components/crypto-payment"
import { Button } from "@modules/common/components/ui"
import { OctoPayCheckoutButton } from "@octopay/medusa-storefront/react"
import { useElements, useStripe } from "@stripe/react-stripe-js"
import { useParams, useSearchParams } from "next/navigation"
import React, { useEffect, useRef, useState } from "react"
import { PlaceOrderFeedback, usePlaceOrder } from "../place-order"

export { PlaceOrderFeedback, usePlaceOrder }

const ORDER_FAILED = "We could not place your order. Please try again."

// The OctoSwitch kit never shows server text (it chooses copy by error code), so a refusal from the backend, such as sizes of
// one product that add up to more than we have, reaches the shopper as its generic "could not start" line. This replaces that
// line with one that is true for every cause (a refused bag or a lost connection) and says nothing has been charged.
const OCTOSWITCH_MESSAGES = {
  startFailed:
    "Payment didn’t start. Check your cart before trying again.",
}

type PaymentButtonProps = {
  cart: HttpTypes.StoreCart
  hasContact?: boolean
  "data-testid": string
}

const PaymentButton: React.FC<PaymentButtonProps> = ({
  cart,
  hasContact,
  "data-testid": dataTestId,
}) => {
  const notReady =
    !cart ||
    !cart.shipping_address ||
    !cart.billing_address ||
    !cart.email ||
    (cart.shipping_methods?.length ?? 0) < 1

  const paymentSession =
    cart.payment_collection?.payment_sessions?.find(
      (session) => session.status === "pending"
    ) ?? cart.payment_collection?.payment_sessions?.[0]

  // Main Store's card step opens before there is a session, so the address names it (?pm=). An open payment has the last word.
  const pm = useSearchParams().get("pm")

  switch (true) {
    case isOctoPayProvider(paymentSession?.provider_id ?? pm):
      return (
        <div data-testid={dataTestId}>
          <OctoPayCheckoutButton
            cartId={cart.id}
            disabled={notReady}
            requireReview
            messages={OCTOSWITCH_MESSAGES}
          />
        </div>
      )
    case isCrypto(paymentSession?.provider_id) && !!paymentSession:
      return (
        <CryptoPaymentButton
          cart={cart}
          paymentSession={paymentSession!}
          hasContact={hasContact}
          notReady={notReady}
        />
      )
    case isStripeLike(paymentSession?.provider_id):
      return (
        <StripePaymentButton
          notReady={notReady}
          cart={cart}
          data-testid={dataTestId}
        />
      )
    default:
      return <Button disabled>Select a payment method</Button>
  }
}

// Crypto: the customer pays on chain in CryptoPayment (address, QR, tx hash).
// Once the backend verified the transaction the cart can be completed.
export const CryptoPaymentButton = ({
  cart,
  paymentSession,
  hasContact,
  notReady,
}: {
  cart: HttpTypes.StoreCart
  paymentSession: HttpTypes.StorePaymentSession
  hasContact?: boolean
  notReady: boolean
}) => {
  const pollRequests = useRequestGeneration([paymentSession.id])
  const pollRunning = useRef(false)
  const [verified, setVerified] = useState(false)
  const [verificationError, setVerificationError] = useState<string | null>(null)
  const order = usePlaceOrder(cart.id, [paymentSession.id])
  const { submitting, submit } = order

  useEffect(() => {
    setVerified(false)
    setVerificationError(null)
  }, [paymentSession.id])

  useEffect(() => {
    if (verified) {
      return
    }

    const check = async () => {
      if (pollRunning.current) return
      pollRunning.current = true
      const current = pollRequests.begin()
      try {
        const ok = await isCryptoSessionVerified(paymentSession.id)
        if (current()) {
          setVerificationError(null)
          if (ok) setVerified(true)
        }
      } catch {
        if (current()) setVerificationError("Payment status unavailable. We’ll check again automatically.")
      } finally {
        pollRunning.current = false
      }
    }

    check()
    const timer = setInterval(check, 5_000)

    return () => {
      pollRequests.invalidate()
      clearInterval(timer)
    }
  }, [paymentSession.id, verified, pollRequests])

  return (
    <div className="flex flex-col gap-y-6" data-testid="crypto-payment-step">
      <CryptoPayment cart={cart} paymentSession={paymentSession} hasContact={hasContact} />
      <div>
        <Button
          disabled={notReady || !verified}
          isLoading={submitting}
          onClick={submit}
          size="large"
          data-testid="submit-order-button"
        >
          Place order
        </Button>
        {!verified && (
          <p className="txt-small text-ui-fg-subtle mt-2">
            You can place your order once payment is verified.
          </p>
        )}
        <PlaceOrderFeedback
          order={order}
          error={verificationError}
          data-testid="crypto-payment-error-message"
        />
      </div>
    </div>
  )
}

const StripePaymentButton = ({
  cart,
  notReady,
  "data-testid": dataTestId,
}: {
  cart: HttpTypes.StoreCart
  notReady: boolean
  "data-testid"?: string
}) => {
  const stripe = useStripe()
  const elements = useElements()
  const order = usePlaceOrder(cart.id, [cart.id, stripe, elements])
  const { submitting, lock, unlock, complete } = order
  const { countryCode } = useParams()

  const disabled = !stripe || !elements ? true : false

  const requests = useRequestGeneration([cart.id, stripe, elements])
  const handlePayment = async () => {
    if (!stripe || !elements || !cart) {
      return
    }

    if (!lock()) return
    const current = requests.begin()

    await stripe
      .confirmPayment({
        elements,
        confirmParams: {
          return_url: `${window.location.origin}/api/payment-return?cart_id=${cart.id}&country_code=${countryCode}`,
          payment_method_data: {
            billing_details: {
              name:
                cart.billing_address?.first_name +
                " " +
                cart.billing_address?.last_name,
              address: {
                city: cart.billing_address?.city ?? undefined,
                country: cart.billing_address?.country_code ?? undefined,
                line1: cart.billing_address?.address_1 ?? undefined,
                line2: cart.billing_address?.address_2 ?? undefined,
                postal_code: cart.billing_address?.postal_code ?? undefined,
                state: cart.billing_address?.province ?? undefined,
              },
              email: cart.email,
              phone: cart.billing_address?.phone ?? undefined,
            },
          },
        },
        // Only leave the site when the selected method actually requires it, so
        // card payments still complete inline.
        redirect: "if_required",
      })
      .then(
        ({ error, paymentIntent }) => {
          if (!current()) return
          if (error) {
            const pi = error.payment_intent

            if (
              (pi && pi.status === "requires_capture") ||
              (pi && pi.status === "succeeded")
            ) {
              return complete()
            }

            unlock(error.type === "card_error" || error.type === "validation_error" ? error.message || ORDER_FAILED : ORDER_FAILED)
            return
          }

          if (
            paymentIntent.status === "requires_capture" ||
            paymentIntent.status === "succeeded"
          ) {
            return complete()
          }

          unlock()
        },
        () => { if (current()) unlock(ORDER_FAILED) }
      )
  }

  return (
    <>
      <Button
        disabled={disabled || notReady}
        onClick={handlePayment}
        size="large"
        isLoading={submitting}
        data-testid={dataTestId}
      >
        Place order
      </Button>
      <PlaceOrderFeedback order={order} data-testid="stripe-payment-error-message" />
    </>
  )
}

export default PaymentButton
