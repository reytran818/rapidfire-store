"use client"

import { useCurrentActionState } from "@lib/hooks/use-current-action-state"
import { track } from "@lib/tracking/track"
import { useEffect } from "react"

import { withClientFallback } from "@lib/util/client-action"
import { keepEntries } from "@lib/util/keep-entries"

import { applyToAffiliate, type ApplyState } from "@lib/data/affiliate"
import { SubmitButton } from "@modules/checkout/components/submit-button"
import Input from "@modules/common/components/input"
import LocalizedClientLink from "@modules/common/components/localized-client-link"

export default function ApplyForm() {
  const [state, action] = useCurrentActionState<ApplyState | null, FormData>(withClientFallback(applyToAffiliate, { ok: false, message: "We could not submit your application. Please try again." }), null, [])

  const applied = !!state?.ok
  useEffect(() => {
    if (applied) track({ type: "lead", kind: "affiliate_apply" })
  }, [applied])

  if (state?.ok) {
    return (
      <div
        className="rounded-panel border border-hairline bg-panel p-4 text-base-regular"
        role="status"
        data-testid="affiliate-apply-done"
      >
        {state.message}
      </div>
    )
  }

  return (
    <form action={action} ref={keepEntries} className="original-affiliate-form flex w-full flex-col gap-y-4" data-testid="affiliate-apply-form">
      <Input label="Your name" name="name" required autoComplete="name" maxLength={120} data-testid="affiliate-name" />
      <Input label="Email" name="email" type="email" required autoComplete="email" maxLength={254} data-testid="affiliate-email" />
      <Input label="Website or social profile (optional)" name="website" maxLength={300} data-testid="affiliate-website" />
      <label className="flex flex-col gap-1 text-small-regular">
        <span className="text-ui-fg-subtle">Tell us about your audience (optional)</span>
        <textarea
          name="message"
          maxLength={1500}
          rows={4}
          className="rounded-panel border border-hairline bg-panel-sunken p-3 text-base-regular"
        />
      </label>
      {/* Honeypot: people never see or fill this. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>
          Company
          <input name="company" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <label className="mt-2 flex min-h-11 items-start gap-3 text-note">
        <input type="checkbox" name="accept_terms" required className="mt-1 size-5 shrink-0 accent-action" data-testid="affiliate-terms" />
        <span>
          I am 21 or older and I accept the{" "}
          <LocalizedClientLink href="/affiliates/terms" className="underline underline-offset-4">
            affiliate terms
          </LocalizedClientLink>
          .
        </span>
      </label>
      {state && !state.ok && state.message ? (
        <p className="text-small-regular text-danger" role="alert" data-testid="affiliate-apply-error">
          {state.message}
        </p>
      ) : null}
      <SubmitButton className="mt-3 w-full" data-testid="affiliate-submit">
        Apply
      </SubmitButton>
    </form>
  )
}
