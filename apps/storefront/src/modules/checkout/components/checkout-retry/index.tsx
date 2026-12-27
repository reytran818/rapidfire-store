"use client"

import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"
import { actionButtonClasses } from "@modules/design/components/action-button-classes"

/**
 * Reads the checkout page again on the server (router.refresh), keeping the URL, so `?step=` and payment-return
 * parameters survive. While it runs the button is aria-disabled, not disabled, so it keeps keyboard focus.
 *
 * A retry that fails again renders the identical alert, so the status region says so (WCAG 4.1.3). The region is there
 * from the first render, and empties while an attempt runs so the next failure is announced again. A retry that
 * succeeds removes this component in the same commit that ends the transition, so the text never shows.
 */
export default function CheckoutRetry() {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [attempted, setAttempted] = useState(false)
  return (
    <div className="flex flex-col items-start">
      <button
        type="button"
        className={actionButtonClasses({ variant: "outline" })}
        aria-disabled={pending}
        onClick={() => {
          if (!pending) {
            setAttempted(true)
            startTransition(() => router.refresh())
          }
        }}
        data-testid="checkout-options-retry"
      >
        {pending ? "Trying again..." : "Reload options"}
      </button>
      {/* No margin while empty, so the region takes no space. */}
      <p role="status" className="mt-4 text-prose text-danger empty:mt-0">
        {attempted && !pending ? "Checkout options still won’t load. Check your connection and try again." : null}
      </p>
    </div>
  )
}
