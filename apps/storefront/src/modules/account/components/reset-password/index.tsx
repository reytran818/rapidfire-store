"use client"

import { useCurrentActionState } from "@lib/hooks/use-current-action-state"

import { withClientFallback } from "@lib/util/client-action"
import { PASSWORD_MAX, PASSWORD_MIN, PASSWORD_RULE } from "@lib/util/password-rule"
import { keepEntries } from "@lib/util/keep-entries"

import { resetCustomerPassword } from "@lib/data/customer"
import ErrorMessage from "@modules/checkout/components/error-message"
import { SubmitButton } from "@modules/checkout/components/submit-button"
import Input from "@modules/common/components/input"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { useParams } from "next/navigation"

type Props = {
  token: string
  email: string
}

/** Sets the password from a claim / reset link (token and email in the URL). */
const ResetPassword = ({ token, email }: Props) => {
  const { countryCode } = useParams() as { countryCode: string }
  const [message, formAction] = useCurrentActionState(withClientFallback(resetCustomerPassword, { state: "error", error: "We could not reset your password. Please try again." }), null, [])

  return (
    <div
      className="original-auth-panel rf-auth-reset"
      data-testid="reset-password-page"
    >
      <h1 className="font-display">Set your password</h1>
      <p className="mb-6 text-prose text-fg-muted">
        Choose a password for <strong>{email}</strong>.
      </p>
      <form className="w-full" action={formAction} ref={keepEntries}>
        <input type="hidden" name="token" value={token} />
        <input type="hidden" name="email" value={email} />
        <input type="hidden" name="country_code" value={countryCode} />
        <div className="flex flex-col w-full gap-y-2">
          <Input
            label="New password"
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={PASSWORD_MIN}
            maxLength={PASSWORD_MAX}
            aria-describedby="reset-password-rule"
            required
            data-testid="reset-password-input"
          />
          <p id="reset-password-rule" className="text-note text-fg-muted" data-testid="password-rule">
            {PASSWORD_RULE}
          </p>
          <Input
            label="Confirm password"
            name="password_confirmation"
            type="password"
            autoComplete="new-password"
            minLength={PASSWORD_MIN}
            maxLength={PASSWORD_MAX}
            required
            data-testid="reset-password-confirm-input"
          />
        </div>
        <ErrorMessage
          error={message?.state === "error" ? message.error : null}
          data-testid="reset-password-error-message"
        />
        <SubmitButton
          data-testid="reset-password-submit-button"
          className="w-full mt-6"
        >
          Save password
        </SubmitButton>
      </form>
      <span className="mt-6 border-t border-hairline pt-3 text-note text-fg-muted">
        Link not working?{" "}
        <LocalizedClientLink href="/account?view=claim" className="min-w-11 text-action-text underline underline-offset-4">
          Request new link
        </LocalizedClientLink>
        .
      </span>
    </div>
  )
}

export default ResetPassword
