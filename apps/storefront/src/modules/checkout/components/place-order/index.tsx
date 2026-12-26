"use client"

import { track } from "@lib/tracking/track"
import { useRequestGeneration } from "@lib/hooks/use-request-generation"
import { placeOrder } from "@lib/bag/actions"
import { ORDER_UNCONFIRMED } from "@lib/util/order-outcome"
import { Button } from "@modules/common/components/ui"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { unstable_rethrow } from "next/navigation"
import React, { useCallback, useEffect, useRef, useState } from "react"
import ErrorMessage from "../error-message"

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

/** The checkout guard's refusal when a buyer holds too many open unpaid Cash App orders. */
export const isCashAppCap = (message: string | null) => !!message && /unpaid cash app orders/i.test(message)

const OrdersLink = (props: { "data-testid": string }) => (
  <LocalizedClientLink href="/account/orders" className="inline-flex min-h-btn-md items-center rounded-btn bg-fg px-4 font-display font-bold text-canvas" {...props}>
    See my orders
  </LocalizedClientLink>
)

/**
 * What the shopper sees after Place order did not redirect. A refusal is a plain error, the one for too many unpaid Cash App
 * orders with the way to them. An unknown outcome (the answer was lost) is announced as such, never as a failure or a
 * success, with the orders page to check and a Try again that completes the same cart (it returns that cart's one order if
 * it was placed). A guest has no such page, and the emails say everything that a guest needs: how to pay an order, and its number.
 */
export const PlaceOrderFeedback = ({
  order,
  error,
  guest,
  others,
  "data-testid": dataTestId,
}: {
  order: Pick<ReturnType<typeof usePlaceOrder>, "errorMessage" | "unconfirmed" | "submitting" | "submit">
  /** Another message for this step (crypto verification), shown when Place order has nothing to say. */
  error?: string | null
  guest?: boolean
  /** Whether this page offers another way to pay. */
  others?: boolean
  "data-testid"?: string
}) => {
  if (!order.unconfirmed && isCashAppCap(order.errorMessage)) {
    return (
      <div
        role="alert"
        className="mt-3 rounded-btn border border-hairline-strong bg-panel p-4 text-body text-danger"
        data-testid="cashapp-cap-message"
      >
        <p className="font-display font-bold text-danger">You have unpaid Cash App orders</p>
        <p className="mt-1 text-fg">
          Pay them first: the email of each order says how. An order that is not paid in time is canceled by itself. Your cart is still here.
          {guest && others && " You can also choose another payment method above."}
        </p>
        {!guest && (
          <div className="mt-3 flex flex-wrap gap-3">
            <OrdersLink data-testid="cashapp-cap-orders-link" />
            {others && <span className="self-center text-fg-muted">or choose another payment method above.</span>}
          </div>
        )}
      </div>
    )
  }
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
        {!guest && <OrdersLink data-testid="order-unconfirmed-orders-link" />}
        <Button
          type="button"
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
