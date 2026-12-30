"use client"

import { useCurrentActionState } from "@lib/hooks/use-current-action-state"

import { reloadShellAfter } from "@lib/revalidation/route-refresh"
import { withClientFallback } from "@lib/util/client-action"
import { keepEntries } from "@lib/util/keep-entries"
import { PASSWORD_MAX, PASSWORD_MIN, PASSWORD_RULE } from "@lib/util/password-rule"

import Input from "@modules/common/components/input"
import ActionButton from "@modules/design/components/action-button"
import { LOGIN_VIEW } from "@modules/account/templates/login-template"
import ErrorMessage from "@modules/checkout/components/error-message"
import { SubmitButton } from "@modules/checkout/components/submit-button"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { signup } from "@lib/data/customer"
import InvitationCode from "../refer/code-field"
import SocialButtons from "@modules/account/components/social-buttons"
import OrDivider from "@modules/account/components/social-buttons/or-divider"
import type { SocialLoginProps } from "@modules/account/templates/login-template"

type Props = {
  setCurrentView: (view: LOGIN_VIEW) => void
  social: SocialLoginProps
}

const signUp = reloadShellAfter(signup)

const Register = ({ setCurrentView, social }: Props) => {
  const [message, formAction] = useCurrentActionState(withClientFallback(signUp, { state: "error", error: "We could not create your account. Please try again." }), null, [])

  return (
    <div
      className="original-auth-panel rf-auth-entry"
      data-testid="register-page"
    >
      <header className="rf-auth-intro rf-editorial-masthead" data-rf-accent="section">
        <h1>Make checkout easier</h1>
        <p className="text-prose">Save your address so you can pick it next time.</p>
      </header>
      <div className="rf-auth-form">
        {message?.state === "verification_required" && (
          <div
            className="w-full mb-4 min-w-0 rounded-panel border border-hairline bg-panel-raised p-4 text-note text-fg"
            data-testid="register-verification-message"
          >
            Check <strong>{message.email}</strong> for a verification link.
            Open the link to verify your email. Then sign in.
          </div>
        )}
        <SocialButtons providers={social.providers} countryCode={social.countryCode} returnTo={social.returnTo} className="w-full" />
        {(social.providers.google || social.providers.apple) && <OrDivider />}
        <form className="w-full flex flex-col" action={formAction} ref={keepEntries}>
          <div className="flex flex-col w-full gap-y-2">
            <Input
              label="First name"
              name="first_name"
              required
              autoComplete="given-name"
              data-testid="first-name-input"
            />
            <Input
              label="Last name"
              name="last_name"
              required
              autoComplete="family-name"
              data-testid="last-name-input"
            />
            <Input
              label="Email"
              name="email"
              required
              type="email"
              autoComplete="email"
              data-testid="email-input"
            />
            <Input
              label="Phone"
              name="phone"
              type="tel"
              autoComplete="tel"
              data-testid="phone-input"
            />
            <Input
              key={message?.state === "verification_required" ? "sent" : "password"}
              label="Password"
              name="password"
              required
              type="password"
              autoComplete="new-password"
              minLength={PASSWORD_MIN}
              maxLength={PASSWORD_MAX}
              aria-describedby="register-password-rule"
              data-testid="password-input"
            />
            <p id="register-password-rule" className="text-note text-fg-muted" data-testid="password-rule">
              {PASSWORD_RULE}
            </p>
          </div>
          <ErrorMessage
            error={message?.state === "error" ? message.error : null}
            data-testid="register-error"
          />
          <InvitationCode />
          <label className="mt-4 flex min-h-11 items-start gap-x-3 text-small-regular text-ui-fg-base" htmlFor="register-marketing">
            <input
              id="register-marketing"
              type="checkbox"
              name="marketing"
              className="mt-0.5 h-5 w-5 shrink-0 accent-action"
              data-testid="register-marketing"
            />
            <span>Email me news and offers. We send a confirmation email first; you can unsubscribe at any time.</span>
          </label>
          <span className="text-center text-ui-fg-base text-small-regular mt-6">
            By creating an account, you agree to Rapid Fire&apos;s{" "}
            <LocalizedClientLink
              href="/legal/privacy"
              className="underline"
            >
              Privacy Policy
            </LocalizedClientLink>{" "}
            and{" "}
            <LocalizedClientLink
              href="/legal/terms"
              className="underline"
            >
              Terms of Use
            </LocalizedClientLink>
            .
          </span>
          <SubmitButton className="w-full mt-6" data-testid="register-button">
            Create account
          </SubmitButton>
        </form>
        <div className="rf-auth-alternatives">
          <ActionButton variant="outline" onClick={() => setCurrentView(LOGIN_VIEW.SIGN_IN)}>
            Sign in
          </ActionButton>
        </div>
      </div>
    </div>
  )
}

export default Register
