"use client"

import { useState } from "react"
import { useCurrentActionState } from "@lib/hooks/use-current-action-state"

import { withClientFallback } from "@lib/util/client-action"
import { keepEntries } from "@lib/util/keep-entries"

import { type EmailPreferences, saveEmailPreferences, type SaveResult } from "@lib/data/email-preferences"
import { SubmitButton } from "@modules/checkout/components/submit-button"

const STATUS_TEXT: Record<EmailPreferences["marketing"], string> = {
  none: "Off. We do not send you marketing email.",
  pending: "Waiting for you to confirm. Open the confirmation email we sent and press Confirm.",
  confirmed: "On. You confirmed this address.",
}

/**
 * Account > Email preferences. Order and account email is always on (it is about your orders and sign-in).
 * Marketing email is OFF unless you turn it on AND confirm the email we send. Abandoned-checkout reminders are on
 * until you turn them off or unsubscribe.
 */
export default function EmailPreferencesForm({ initial }: { initial: EmailPreferences }) {
  const [state, formAction] = useCurrentActionState<SaveResult | null, FormData>(withClientFallback(saveEmailPreferences, { ok: false, message: "We could not save your preferences. Please try again." }), null, [])
  // What the store holds now. A failed save must not bring back the choices from when the page opened.
  const [saved, setSaved] = useState<EmailPreferences | null>(null)
  if (state?.ok && state.preferences !== saved) setSaved(state.preferences)
  const current = saved ?? initial

  return (
    <form action={formAction} ref={keepEntries} className="flex max-w-prose flex-col gap-6" data-testid="email-preferences-form" key={JSON.stringify(current)}>
      <input type="hidden" name="was_marketing" value={current.marketing} />

      <section aria-labelledby="transactional-email-heading" className="grid gap-2 border-b border-hairline pb-4">
        <h2 id="transactional-email-heading" className="font-display text-prose font-bold">Order and account emails</h2>
        <p className="text-note text-fg-muted">
          Order confirmations, payment and shipping updates, refunds, password resets and account notices. These are
          always on.
        </p>
      </section>

      {current.unsubscribed && (
        <p
          className="rounded-panel border border-hairline bg-panel p-3 text-small-regular"
          role="status"
          data-testid="email-unsubscribed-note"
        >
          You unsubscribed from marketing email. To receive it again, turn on marketing email below and confirm the
          email we send.
        </p>
      )}

      <div className="grid gap-3 border-b border-hairline pb-4">
        <p id="pref-marketing-status" className="border-l border-hairline-strong bg-panel-raised p-3 text-note text-fg" data-testid="pref-marketing-status">
          {STATUS_TEXT[current.marketing]}
        </p>
        <label className="flex min-h-11 items-start gap-x-3" htmlFor="pref-marketing">
          <input
            id="pref-marketing"
            aria-describedby="pref-marketing-status"
            type="checkbox"
            name="marketing"
            defaultChecked={current.marketing !== "none"}
            className="mt-1 h-5 w-5 shrink-0 accent-action"
            data-testid="pref-marketing"
          />
          <span className="text-base-semi">News and offers by email</span>
        </label>
      </div>

      <div className="flex flex-col gap-y-1">
        <label className="flex min-h-11 items-start gap-x-3" htmlFor="pref-reminders">
          <input
            id="pref-reminders"
            type="checkbox"
            name="cart_reminders"
            defaultChecked={current.cart_reminders}
            disabled={current.unsubscribed}
            className="mt-1 h-5 w-5 shrink-0 accent-action"
            data-testid="pref-reminders"
          />
          <span>
            <span className="text-base-semi block">Reminders about items left in your cart</span>
            <span className="text-small-regular text-ui-fg-subtle block">
              At most two emails about a cart you started and did not finish.
            </span>
          </span>
        </label>
      </div>

      <div className="flex flex-col gap-y-1">
        <label className="flex min-h-11 items-start gap-x-3" htmlFor="pref-stock-alerts">
          <input
            id="pref-stock-alerts"
            type="checkbox"
            name="stock_alerts"
            defaultChecked={current.stock_alerts}
            disabled={current.unsubscribed}
            className="mt-1 h-5 w-5 shrink-0 accent-action"
            data-testid="pref-stock-alerts"
          />
          <span>
            <span className="text-base-semi block">&quot;Email me when it&apos;s back&quot; notices</span>
            <span className="text-small-regular text-ui-fg-subtle block">
              One email for each sold-out item you asked us to watch. Turning this off cancels those requests.
            </span>
          </span>
        </label>
      </div>

      <div className="flex flex-col gap-y-1">
        <label className="flex min-h-11 items-start gap-x-3" htmlFor="pref-reorder">
          <input
            id="pref-reorder"
            type="checkbox"
            name="reorder_reminders"
            defaultChecked={current.reorder_reminders && current.marketing === "confirmed" && !current.unsubscribed}
            disabled={current.unsubscribed || current.marketing !== "confirmed"}
            className="mt-1 h-5 w-5 shrink-0 accent-action"
            data-testid="pref-reorder"
          />
          <span>
            <span className="text-base-semi block">Running-low reminders</span>
            <span className="text-small-regular text-ui-fg-subtle block">
              At most one email a week, about a product you buy often. Needs news and offers turned on and confirmed.
            </span>
          </span>
        </label>
      </div>

      {state && (
        <p
          role={state.ok ? "status" : "alert"}
          className={state.ok ? "text-small-regular" : "text-small-regular text-danger"}
          data-testid="email-preferences-message"
        >
          {state.message}
        </p>
      )}

      <div>
        <SubmitButton className="w-full small:w-auto" data-testid="email-preferences-save">Save preferences</SubmitButton>
      </div>
    </form>
  )
}
