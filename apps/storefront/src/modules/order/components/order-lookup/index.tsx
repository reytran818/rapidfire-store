"use client"

import { lookUpOrder } from "@lib/data/order-lookup"
import { useCurrentActionState } from "@lib/hooks/use-current-action-state"
import { withoutError, type FieldErrors } from "@lib/util/checkout-fields"
import { withClientFallback } from "@lib/util/client-action"
import { keepEntries } from "@lib/util/keep-entries"
import { formatOrderDate } from "@lib/util/order-date"
import { LOOKUP_UNAVAILABLE, lookupErrors, readLookup, stageView, type FoundOrder, type LookupState } from "@lib/util/order-lookup"
import ErrorMessage from "@modules/checkout/components/error-message"
import { Field } from "@modules/checkout/components/one-screen/fields"
import { SubmitButton } from "@modules/checkout/components/submit-button"
import { useEffect, useRef, useState } from "react"
import Help from "../help"
import OrderProgress from "../order-progress"
import TrackingDetails from "../tracking-details"

/** The answer. Its heading takes the focus, so it is read out and stands on the screen of a phone. */
function Found({ order }: { order: FoundOrder }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [order])
  const { text, steps } = stageView(order)
  return (
    <section aria-labelledby="found-order" className="mt-6 grid gap-4 border-t border-hairline pt-6" data-testid="order-lookup-result" data-stage={order.stage}>
      <div>
        <h2 id="found-order" ref={heading} tabIndex={-1} className="font-display text-section-title font-bold">
          Order {order.number}
        </h2>
        <p className="text-note text-fg-muted">Placed {formatOrderDate(order.placed_at)}</p>
      </div>
      <p className="text-body text-fg">{text}</p>
      {steps.length > 0 && <OrderProgress steps={steps} />}
      <TrackingDetails tracking={order.tracking} />
      <Help />
    </section>
  )
}

/** Guest order lookup: the order number and the email of the order. */
export default function OrderLookup() {
  const [state, action, pending] = useCurrentActionState<LookupState, FormData>(withClientFallback(lookUpOrder, { error: LOOKUP_UNAVAILABLE }), null)
  // What the browser finds wrong. The server says the same about a press from before this script ran, and speaks until then.
  const [found, setFound] = useState<FieldErrors | null>(null)
  const errors = found ?? (state && "errors" in state ? state.errors : {})
  // An answer goes as soon as the next question is asked, also when that one is stopped here, so it cannot be taken for the new one.
  const [stopped, setStopped] = useState(false)
  const answer = pending || stopped ? null : state

  const check = (event: React.FormEvent<HTMLFormElement>) => {
    const form = event.currentTarget
    const wrong = lookupErrors(readLookup(new FormData(form)))
    const [first] = Object.keys(wrong)
    setFound(wrong)
    setStopped(!!first)
    if (!first) return
    event.preventDefault()
    form.querySelector<HTMLInputElement>(`[name="${first}"]`)?.focus()
  }

  return (
    <>
      <form
        action={action}
        onSubmit={check}
        onChange={({ target }: React.ChangeEvent<HTMLFormElement>) => setFound(withoutError(errors, target.name))}
        noValidate
        ref={keepEntries}
        className="grid gap-3"
      >
        <Field
          name="order_number"
          label="Order number"
          errors={errors}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          // The keyboard of a phone says "next" here.
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.currentTarget.form?.querySelector<HTMLInputElement>('[name="email"]')?.focus()
          }}
          data-testid="lookup-number-input"
        />
        <Field name="email" label="Email used at checkout" type="email" errors={errors} autoComplete="email" enterKeyHint="search" data-testid="lookup-email-input" />
        <ErrorMessage error={answer && "error" in answer ? answer.error : null} data-testid="order-lookup-error" />
        <SubmitButton className="mt-3 w-full" data-testid="order-lookup-button">
          Check status
        </SubmitButton>
      </form>
      {answer && "order" in answer && <Found order={answer.order} />}
    </>
  )
}
