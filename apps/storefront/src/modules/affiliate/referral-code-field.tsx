"use client"

import { useCurrentActionState } from "@lib/hooks/use-current-action-state"

import { withClientFallback } from "@lib/util/client-action"

import { type ApplyState } from "@lib/data/affiliate"
import { applyReferralCode } from "@lib/bag/actions"
import { SubmitButton } from "@modules/checkout/components/submit-button"
import { Input } from "@modules/common/components/ui"
import { useState } from "react"

/** Optional "Referral code" box for checkout. Records the code against the cart on the server; changes no price. */
export default function ReferralCodeField() {
  const [open, setOpen] = useState(false)
  const [state, action] = useCurrentActionState<ApplyState | null, FormData>(withClientFallback(applyReferralCode, { ok: false, message: "We could not apply that code. Please try again." }), null, [])

  return (
    <div className="w-full">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="min-h-11 txt-medium my-2 font-semibold text-fg underline underline-offset-4 hover:text-ui-fg-interactive-hover"
        data-testid="add-referral-button"
      >
        Have a referral code?
      </button>
      {open ? (
        <form action={action} className="flex w-full items-end gap-x-2">
          <Input
            className="size-full"
            name="referral"
            type="text"
            aria-label="Referral code"
            autoComplete="off"
            maxLength={32}
            data-testid="referral-input"
          />
          <SubmitButton variant="secondary" data-testid="referral-apply-button">
            Add
          </SubmitButton>
        </form>
      ) : null}
      {state?.message ? (
        <p
          className={state.ok ? "txt-small mt-1 text-ui-fg-subtle" : "txt-small mt-1 text-danger"}
          role={state.ok ? "status" : "alert"}
          data-testid="referral-message"
        >
          {state.message}
        </p>
      ) : null}
    </div>
  )
}
