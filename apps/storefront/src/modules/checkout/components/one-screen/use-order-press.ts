"use client"

import { submitCheckout } from "@lib/bag/actions"
import { track } from "@lib/tracking/track"
import type { FieldErrors } from "@lib/util/checkout-fields"
import { unstable_rethrow } from "next/navigation"
import { useCallback, useEffect, useRef, useState, useTransition } from "react"

type Press = Parameters<typeof submitCheckout>[0]
type Answer = Parameters<Parameters<typeof submitCheckout>[1]>[0]

/** An order takes a second or two. After this time the page says that it takes long. */
const SLOW_MS = 15_000
/**
 * The answer to a press ends with this page as it is now. The shopper leaves for the payment page when that is drawn, at the latest after
 * this time: it does not come when nothing about the cart has changed.
 */
const DRAWN_MS = 2000
/** The payment page of Main Store has not come after this time: it does not answer, or the browser stopped the change of page. */
const LEAVE_MS = 15_000
const NOT_OPENED = "Payment page didn’t open. Check your connection and try again."

/**
 * "Place order" on the checkout screen: one trip that saves, opens the payment and orders. One press at a time, and after a
 * success the button stays locked: the next page is on its way.
 *
 * `unconfirmed`: the answer to a press got lost, so there may be an order (see `usePlaceOrder`). Only the backend's word ends
 * that. A later press that was stopped before it came to the order says nothing about the earlier one.
 *
 * `slow`: the press has waited for a long time. Next runs one server action at a time, so a single request that never ends holds
 * up every later one, and only loading the page again gets the shopper out of that.
 */
export function useOrderPress({ page, onFieldErrors, onSignedOut, onPaymentStep }: {
  /** Another one each time the server has sent this page. */
  page: unknown
  onFieldErrors: (errors: FieldErrors) => void
  /** The cart belongs to an account, and the sign-in ran out. */
  onSignedOut: () => void
  /** Goes on to the step where the method is paid, before there is an order. */
  onPaymentStep: () => void
}) {
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [slow, setSlow] = useState(false)
  const [leaving, startLeaving] = useTransition()
  const locked = useRef(false)
  const here = useRef(false)
  const going = useRef<number>(undefined)
  /** Goes to the payment page, once. */
  const leave = useRef<() => void>(undefined)
  // An iPhone cuts off whatever is still arriving when a page is left. Half of this page would then make React put an error page in
  // its place, until the payment page is there.
  useEffect(() => leave.current?.(), [page])
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
      leave.current = undefined
      clearTimeout(going.current)
    }
  }, [])

  useEffect(() => {
    if (!submitting) return
    const timer = setTimeout(() => setSlow(true), SLOW_MS)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [submitting])

  const unlock = useCallback((message: string | null) => {
    // The kind of failure only, never its text (it can quote the cart).
    if (message) track({ type: "order_error", kind: message === NOT_OPENED ? "payment_page" : "place_order" })
    locked.current = false
    setSubmitting(false)
    setErrorMessage(message)
  }, [])

  // Back from the payment page: the browser can show this page the way it was left, with the button locked.
  useEffect(() => {
    const back = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      leave.current = undefined
      clearTimeout(going.current)
      unlock(null)
    }
    window.addEventListener("pageshow", back)
    return () => window.removeEventListener("pageshow", back)
  }, [unlock])

  // The page that followed is this one again, because the cart changed in another tab for example: say so, and let the button work.
  const left = useRef(false)
  useEffect(() => {
    if (leaving) left.current = true
    else if (left.current) {
      left.current = false
      unlock(NOT_OPENED)
    }
  }, [leaving, unlock])

  const place = async (press: Press) => {
    if (locked.current) return
    locked.current = true
    setSubmitting(true)
    setErrorMessage(null)
    let open = true
    const close = (answer: Answer | null) => {
      if (!open) return
      open = false
      if (answer?.ok) {
        // Whoever left the checkout in the meantime is not fetched back to pay.
        if (!here.current) return
        if (!answer.url) return startLeaving(onPaymentStep)
        const { url } = answer
        leave.current = () => {
          leave.current = undefined
          clearTimeout(going.current)
          window.location.assign(url)
          going.current = window.setTimeout(() => unlock(NOT_OPENED), LEAVE_MS)
        }
        going.current = window.setTimeout(leave.current, DRAWN_MS)
        return
      }
      if (!answer || answer.outcome === "unknown") {
        track({ type: "order_error", kind: "place_order" })
        setUnconfirmed(true)
        return unlock(null)
      }
      if (answer.outcome === "refused") setUnconfirmed(false)
      unlock(answer.message || null)
      if (answer.errors) onFieldErrors(answer.errors)
      if (answer.signIn) onSignedOut()
    }
    try {
      // The answer counts as soon as it is there, before the cart is read once more.
      await submitCheckout(press, close)
    } catch (error) {
      try {
        unstable_rethrow(error)
      } catch (redirect) {
        // The order is placed and Next is on the way to its page.
        open = false
        throw redirect
      }
    } finally {
      close(null)
    }
  }

  return { submitting, errorMessage, unconfirmed, slow, place }
}
