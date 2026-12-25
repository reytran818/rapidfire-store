"use client"

import { track } from "@lib/tracking/track"
import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import {
  isCashAppProvider,
  isCrypto,
  isManual,
  isOctoPayProvider,
  isStripeLike,
} from "@lib/constants"
import { placeOrder } from "@lib/bag/actions"
import { ORDER_UNCONFIRMED } from "@lib/util/order-outcome"
import { isCryptoSessionVerified } from "@lib/data/cart"
import { HttpTypes } from "@medusajs/types"
import CryptoPayment from "@modules/checkout/components/crypto-payment"
import { CashAppCheckoutNote } from "../cashapp-payment/checkout-note"
import { Button } from "@modules/common/components/ui"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import "@modules/checkout/components/octopay-theme"
import { OctoPayCheckoutButton } from "@octopay/medusa-storefront/react"
import { useElements, useStripe } from "@stripe/react-stripe-js"
import { unstable_rethrow, useParams, useSearchParams } from "next/navigation"
import React, { useCallback, useEffect, useRef, useState } from "react"
import ErrorMessage from "../error-message"

const ORDER_FAILED = "We could not place your order. Please try again."

// The OctoSwitch kit never shows server text (it chooses copy by error code), so a refusal from the backend, such as sizes of
// one product that add up to more than we have, reaches the shopper as its generic "could not start" line. This replaces that
// line with one that is true for every cause (a refused bag or a lost connection) and says nothing has been charged.
const OCTOSWITCH_MESSAGES = {
  startFailed:
    "We could not start your payment. Check your cart, for example a product whose sizes add up to more than we have, and your connection, then try again. Nothing has been charged.",
}

/**
 * Places the order once, for the cart id given here (kept for retries: the server clears the cart cookie before its
 * redirect, so a retry after a lost answer must still name the original cart, whose completion returns its one order).
 * `placeOrder` RETURNS `{ ok: false, outcome, message }` when it did not redirect: `refused` shows the backend's text,
 * `unknown` (the answer was lost) and a thrown transport failure set `unconfirmed` and show ORDER_UNCONFIRMED: the
 * order may exist, so it is never called a failure or a success, and nothing about the attempt is stored anywhere.
 * Trying again completes the same cart id, which returns its one order if it was placed. On success it redirects:
 * Next delivers that redirect to the caller as a thrown error, which must be
 * rethrown (Next's router handles it), never shown as a failure. The button
 * stays locked from the first click until a failure comes back, so a second
 * click or a slow redirect can never submit twice.
 */
export const usePlaceOrder = (cartId: string, dependencies: readonly unknown[] = []) => {
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const locked = useRef(false)
  const requests = useRequestGeneration(dependencies)

  const previousDependencies = useRef(dependencies)
  useEffect(() => {
    const previous = previousDependencies.current
    if (previous.length === dependencies.length && dependencies.every((value, index) => Object.is(value, previous[index]))) return
    previousDependencies.current = dependencies
    locked.current = false
    setSubmitting(false)
    setErrorMessage(null)
    setUnconfirmed(false)
  }, [dependencies])

  /** Takes the lock; false when an attempt is already running. */
  const lock = useCallback(() => {
    if (locked.current) return false
    locked.current = true
    setSubmitting(true)
    setErrorMessage(null)
    setUnconfirmed(false)
    return true
  }, [])

  /** Releases the lock, with the message to show (if any). */
  const unlock = useCallback((message: string | null = null, outcomeUnknown = false) => {
    // The kind of failure only, never its text (it can quote the cart).
    if (message) track({ type: "order_error", kind: "place_order" })
    locked.current = false
    setSubmitting(false)
    setErrorMessage(message)
    setUnconfirmed(outcomeUnknown)
  }, [])

  /** Completes the cart. Call with the lock held. */
  const complete = useCallback(async () => {
    const current = requests.begin()
    let message: string | null = ORDER_UNCONFIRMED
    let unknown = true
    let navigating = false
    try {
      const result = await placeOrder(cartId)
      if (result && "ok" in result) {
        unknown = result.outcome !== "refused"
        message = unknown ? ORDER_UNCONFIRMED : result.message
      } else {
        message = null
        unknown = false
      }
    } catch (error) {
      try {
        unstable_rethrow(error)
      } catch (controlFlow) {
        // Keep the submission lock while Next handles a successful redirect.
        navigating = true
        throw controlFlow
      }
    } finally {
      if (current() && !navigating) unlock(message, unknown && message !== null)
    }
  }, [unlock, requests, cartId])

  /** Lock, complete, unlock: the whole click for the simple methods. */
  const submit = useCallback(async () => {
    if (!lock()) return
    await complete()
  }, [lock, complete])

  return { submitting, errorMessage, unconfirmed, lock, unlock, complete, submit }
}

/**
 * What the shopper sees after Place order did not redirect. A refusal is a plain error. An unknown outcome (the answer
 * was lost) is announced as such, never as a failure or a success, with the orders page to check and a Try again that
 * completes the same cart (it returns that cart's one order if it was placed).
 */
export const PlaceOrderFeedback = ({
  order,
  error,
  "data-testid": dataTestId,
}: {
  order: Pick<ReturnType<typeof usePlaceOrder>, "errorMessage" | "unconfirmed" | "submitting" | "submit">
  /** Another message for this step (crypto verification), shown when Place order has nothing to say. */
  error?: string | null
  "data-testid"?: string
}) => {
  if (!order.unconfirmed) return <ErrorMessage error={order.errorMessage || error} data-testid={dataTestId} />
  return (
    <div
      role="alert"
      className="rf-checkout-error mt-3 border border-hairline-strong bg-panel-raised p-4 text-body text-fg"
      data-testid={dataTestId}
    >
      <p className="font-bold text-danger">{ORDER_UNCONFIRMED}</p>
      <p className="mt-1 text-fg-muted">Trying again uses this same cart, so it will not place a second order.</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <LocalizedClientLink
          href="/account/orders"
          className="inline-flex min-h-btn-md items-center rounded-btn bg-fg px-4 font-display font-bold text-canvas"
          data-testid="order-unconfirmed-orders-link"
        >
          See my orders
        </LocalizedClientLink>
        <Button
          variant="secondary"
          isLoading={order.submitting}
          onClick={order.submit}
          data-testid="order-unconfirmed-retry"
        >
          Try again
        </Button>
      </div>
    </div>
  )
}

type PaymentButtonProps = {
  cart: HttpTypes.StoreCart
  "data-testid": string
}

const PaymentButton: React.FC<PaymentButtonProps> = ({
  cart,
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

  // OctoSwitch is chosen on the payment step and carried in ?pm=.
  const chosen = useSearchParams().get("pm")

  switch (true) {
    case isOctoPayProvider(chosen):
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
          notReady={notReady}
        />
      )
    case isCashAppProvider(paymentSession?.provider_id) && !!paymentSession:
      return (
        <CashAppPaymentButton
          cartId={cart.id}
          paymentSession={paymentSession!}
          notReady={notReady}
          data-testid={dataTestId}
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
    case isManual(paymentSession?.provider_id):
      return (
        <ManualTestPaymentButton cartId={cart.id} notReady={notReady} data-testid={dataTestId} />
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
  notReady,
}: {
  cart: HttpTypes.StoreCart
  paymentSession: HttpTypes.StorePaymentSession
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
        if (current()) setVerificationError("We could not check your payment. We will try again shortly.")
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
      <CryptoPayment cart={cart} paymentSession={paymentSession} />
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
            The button unlocks once your transaction is verified on chain.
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

// Cash App: the customer places the order first, then sends the payment in
// Cash App. Here a note says so; the cashtag, QR code and "Open Cash App" are
// on the order page only. Staff confirm the payment by hand.
const CashAppPaymentButton = ({
  cartId,
  paymentSession,
  notReady,
  "data-testid": dataTestId,
}: {
  cartId: string
  paymentSession: HttpTypes.StorePaymentSession
  notReady: boolean
  "data-testid"?: string
}) => {
  const order = usePlaceOrder(cartId, [paymentSession.id])
  const { submitting, errorMessage, submit } = order

  return (
    <div className="flex flex-col gap-y-6" data-testid="cashapp-payment-step">
      <CashAppCheckoutNote paymentSession={paymentSession} />
      <div>
        <Button
          disabled={notReady}
          isLoading={submitting}
          onClick={submit}
          size="large"
          data-testid={dataTestId ?? "submit-order-button"}
        >
          Place order
        </Button>
        {isCashAppCap(errorMessage) ? (
          <div
            role="alert"
            className="mt-3 rounded-btn border border-hairline-strong bg-panel p-4 text-body text-danger"
            data-testid="cashapp-cap-message"
          >
            <p className="font-display font-bold text-danger">
              You have unpaid Cash App orders
            </p>
            <p className="mt-1 text-fg">
              Please pay or cancel them before placing another one. Your cart
              is still here.
            </p>
            <div className="mt-3 flex flex-wrap gap-3">
              <LocalizedClientLink
                href="/account/orders"
                className="inline-flex min-h-btn-md items-center rounded-btn bg-fg px-4 font-display font-bold text-canvas"
                data-testid="cashapp-cap-orders-link"
              >
                See my orders
              </LocalizedClientLink>
              <span className="self-center text-fg-muted">
                or choose another payment method above.
              </span>
            </div>
          </div>
        ) : (
          <PlaceOrderFeedback order={order} data-testid="cashapp-payment-error-message" />
        )}
      </div>
    </div>
  )
}

/** The checkout guard's refusal when a buyer holds too many open unpaid Cash App orders. */
const isCashAppCap = (message: string | null) =>
  !!message && /unpaid cash app orders/i.test(message)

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

            unlock(error.message || null)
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

const ManualTestPaymentButton = ({ cartId, notReady }: { cartId: string; notReady: boolean; "data-testid"?: string }) => {
  const order = usePlaceOrder(cartId)
  const { submitting, submit } = order

  return (
    <>
      <Button
        disabled={notReady}
        isLoading={submitting}
        onClick={submit}
        size="large"
        data-testid="submit-order-button"
      >
        Place order
      </Button>
      <PlaceOrderFeedback order={order} data-testid="manual-payment-error-message" />
    </>
  )
}

export default PaymentButton
