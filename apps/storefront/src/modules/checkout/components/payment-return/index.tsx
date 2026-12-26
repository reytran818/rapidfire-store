"use client"

import { cartSettlement, checkMainStoreOrder } from "@lib/bag/actions"
import { clearBagSnapshot } from "@lib/bag/snapshot"
import { ADDED_SINCE } from "@lib/util/added-since"
import LocalizedClientLink from "@modules/common/components/localized-client-link/outer"
import { actionButtonClasses } from "@modules/design/components/action-button-classes"
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import SignInAgain from "../sign-in-again"

const NOT_PAID = { title: "Your payment did not complete.", text: "Nothing was ordered, and your cart is still here." }

/** In the words of the plugin's own return page. */
const SAYS = {
  checking: { title: "We are checking your order.", text: "One moment, please." },
  paid: { title: "Your order is confirmed.", text: "Check your email for the order." },
  pending: { title: "We are confirming your payment.", text: "This can take a minute. If you paid, please do not pay again." },
  unavailable: { title: "We could not confirm your order.", text: "Please do not pay again. Check your email for the order, or check here again in a minute." },
  failed: NOT_PAID,
  none: NOT_PAID,
  gone: { title: "There is no open payment.", text: "If you paid, check your email for the order." },
  "signed-out": { title: "Sign in to see your order.", text: "This cart belongs to your account, and you were signed out. If you paid, please do not pay again." },
}

type Answer = Parameters<Parameters<typeof checkMainStoreOrder>[1]>[0]

/** A question without an answer for this long counts as not answered, so the shopper can ask again. */
const PATIENCE_MS = 15_000
const AGAIN_MS = 5000
/** About a minute of checks without a press. */
const CHECKS = 12

/** How the payment on Main Store's page went. Only the backend knows, so it is asked, and asked again while it cannot say yet. */
export default function PaymentReturn({ countryCode }: { countryCode: string }) {
  const { cart, unresolved } = useSyncExternalStore(cartSettlement.subscribe, cartSettlement.getSnapshot, cartSettlement.getServerSnapshot)
  const [state, setState] = useState<keyof typeof SAYS>("checking")
  const [added, setAdded] = useState<Answer["added"]>()
  const [asking, setAsking] = useState(false)
  const [answers, setAnswers] = useState(0)
  const busy = useRef(false)
  const paid = useRef(false)
  const left = useRef(CHECKS)
  const open = state === "pending" || state === "unavailable"

  const check = useCallback(() => {
    if (busy.current) return
    busy.current = true
    setAsking(true)
    let waiting = true
    let answered = false
    const hear = (answer: Answer) => {
      if (waiting) {
        waiting = false
        clearTimeout(patience)
        busy.current = false
        setAsking(false)
        setAnswers((count) => count + 1)
      }
      // A paid order stays paid, whatever a slower question has to say. When the paid cart is gone, what was added since has moved: another
      // page of this browser did that.
      if (paid.current && answer.state !== "paid") {
        if (answer.state === "gone") setAdded((now) => (now === "waiting" ? undefined : now))
        return
      }
      setState(answer.state ?? "unavailable")
      setAdded(answer.added)
      if (answer.state !== "paid") return
      paid.current = true
      clearBagSnapshot()
    }
    const patience = setTimeout(() => hear({ state: null }), PATIENCE_MS)
    checkMainStoreOrder(countryCode, (answer) => {
      // It counts even when it comes late.
      answered = true
      hear(answer)
    })
      .catch(() => undefined)
      .finally(() => { if (!answered) hear({ state: null }) })
  }, [countryCode])

  useEffect(check, [check])
  // Counted from each answer. A paid order is asked about once more while what was added to its cart has no cart of its own.
  useEffect(() => {
    if ((!open && added !== "waiting") || left.current <= 0) return
    const timer = setTimeout(() => {
      left.current -= 1
      check()
    }, AGAIN_MS)
    return () => clearTimeout(timer)
  }, [answers, open, added, check])

  const button = actionButtonClasses({ size: "lg" })
  const link = "inline-flex min-h-11 items-center text-body underline underline-offset-4"
  /** What was added since the payment, or a second cart. The paid one is gone by the time the cart is read again, unless it has to wait. */
  const more = state === "paid" && added !== "waiting" && !unresolved && !!cart?.items?.length
  return (
    <div className="mt-6 grid max-w-prose justify-items-start gap-6" data-testid="payment-return" data-state={state}>
      <div role="status" className="grid gap-2">
        <p className="font-display text-title font-semibold tracking-tight text-fg">{SAYS[state].title}</p>
        <p className="text-prose text-fg-muted">{SAYS[state].text}</p>
        {more && <p className="text-prose text-fg">What you added since is in your cart. It is not part of this order.</p>}
        {added && <p className="text-prose text-fg">{ADDED_SINCE[added]}</p>}
      </div>
      {state === "signed-out" && <SignInAgain />}
      {(open || added === "waiting") && (
        <button type="button" className={button} aria-disabled={asking || undefined} onClick={check} data-testid="payment-return-check">
          {asking ? "Checking…" : "Check again"}
        </button>
      )}
      {(state === "failed" || state === "none") && (
        <LocalizedClientLink href="/checkout" className={button} data-testid="payment-return-pay">
          Pay again
        </LocalizedClientLink>
      )}
      {(open || more || state === "failed" || state === "none") && (
        <LocalizedClientLink href="/cart" className={more ? button : link} data-testid="payment-return-cart">
          {more ? "Go to your cart" : "Back to your cart"}
        </LocalizedClientLink>
      )}
      {(state === "paid" || state === "gone" || state === "signed-out") && (
        <LocalizedClientLink href="/store" className={more || state === "signed-out" ? link : button} data-testid="payment-return-store">
          Back to the menu
        </LocalizedClientLink>
      )}
    </div>
  )
}
