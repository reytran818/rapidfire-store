"use client"

import { useCurrentActionState } from "@lib/hooks/use-current-action-state"

import { withClientFallback } from "@lib/util/client-action"
import { keepEntries } from "@lib/util/keep-entries"

import { requestAccountClaim } from "@lib/data/customer"
import { LOGIN_VIEW } from "@modules/account/templates/login-template"
import ErrorMessage from "@modules/checkout/components/error-message"
import { SubmitButton } from "@modules/checkout/components/submit-button"
import Input from "@modules/common/components/input"
import ActionButton from "@modules/design/components/action-button"

type Props = {
  setCurrentView: (view: LOGIN_VIEW) => void
}

/**
 * For customers migrated from the old store: they have an account but no
 * password. We send them a link to set one (Medusa's reset-password flow).
 */
const ClaimAccount = ({ setCurrentView }: Props) => {
  const [message, formAction] = useCurrentActionState(withClientFallback(requestAccountClaim, { state: "error", error: "We could not request that link. Please try again." }), null, [])

  return (
    <div
      className="original-auth-panel rf-auth-entry"
      data-testid="claim-account-page"
    >
      <header className="rf-auth-intro rf-editorial-masthead" data-rf-accent="section">
        <h1>Claim your account</h1>
        <p className="text-prose">Enter the email you used with our old store to request a password link.</p>
      </header>
      <div className="rf-auth-form">

        {message?.state === "sent" ? (
          <div
            className="w-full min-w-0 rounded-panel border border-hairline bg-panel-raised p-4 text-note text-fg"
            role="status"
            data-testid="claim-account-sent"
          >
            If an account exists for <strong>{message.email}</strong>, a link to
            set your password is on its way. It can take a few minutes. The link
            expires after 15 minutes.
          </div>
        ) : (
          <form className="w-full" action={formAction} ref={keepEntries}>
            <div className="flex flex-col w-full gap-y-2">
              <Input
                label="Email"
                name="email"
                type="email"
                title="Enter a valid email address."
                autoComplete="email"
                required
                data-testid="claim-email-input"
              />
            </div>
            <ErrorMessage
              error={message?.state === "error" ? message.error : null}
              data-testid="claim-error-message"
            />
            <SubmitButton
              data-testid="claim-submit-button"
              className="w-full mt-6"
            >
              Send me the link
            </SubmitButton>
          </form>
        )}

        <div className="rf-auth-alternatives">
          <ActionButton
            variant="outline"
            onClick={() => setCurrentView(LOGIN_VIEW.SIGN_IN)}
            data-testid="claim-back-to-sign-in"
          >
            Sign in
          </ActionButton>
        </div>
      </div>
    </div>
  )
}

export default ClaimAccount
