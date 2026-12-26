"use client"

import LocalizedClientLink from "@modules/common/components/localized-client-link/outer"
import { actionButtonClasses } from "@modules/design/components/action-button-classes"
import ErrorMessage from "../error-message"
import { usePlaceOrder } from "../place-order"

/**
 * This browser still holds a cart that is an order by now: the answer to the press got lost, or the order was placed on another
 * device. Completing a cart again gives its one order (`usePlaceOrder`), so that is how the way to it is found.
 */
export default function OrderedAlready({ cartId }: { cartId: string }) {
  const order = usePlaceOrder(cartId)
  return (
    <div className="grid max-w-prose justify-items-start gap-4" data-testid="checkout-ordered-already">
      <h1 className="font-display text-3xl font-semibold tracking-tight small:text-4xl">This cart was ordered already</h1>
      <p className="text-prose text-fg-muted">Your order is placed. Open it to see its details and how to pay for it.</p>
      <button
        type="button"
        className={actionButtonClasses({ size: "lg" })}
        aria-disabled={order.submitting || undefined}
        onClick={() => void order.submit()}
        data-testid="checkout-see-order"
      >
        {order.submitting ? "Opening your order…" : "See your order"}
      </button>
      <ErrorMessage error={order.errorMessage && "We could not open your order. Check your email for it, or try again."} data-testid="checkout-see-order-error" />
      <LocalizedClientLink href="/store" className="inline-flex min-h-11 items-center text-body underline underline-offset-4">
        Back to the menu
      </LocalizedClientLink>
    </div>
  )
}
