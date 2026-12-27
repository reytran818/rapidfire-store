import { useCurrentActionState } from "@lib/hooks/use-current-action-state"
import { reloadShellAfter } from "@lib/revalidation/route-refresh"
import { withClientFallback } from "@lib/util/client-action"
import { keepEntries } from "@lib/util/keep-entries"
import { login } from "@lib/data/customer"
import { SOCIAL_LABELS } from "@lib/social/shared"
import SocialButtons from "@modules/account/components/social-buttons"
import SocialNotice from "@modules/account/components/social-buttons/notice"
import OrDivider from "@modules/account/components/social-buttons/or-divider"
import { LOGIN_VIEW } from "@modules/account/templates/login-template"
import type { SocialLoginProps } from "@modules/account/templates/login-template"
import ErrorMessage from "@modules/checkout/components/error-message"
import { SubmitButton } from "@modules/checkout/components/submit-button"
import Input from "@modules/common/components/input"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import ActionButton from "@modules/design/components/action-button"

type Props = {
  setCurrentView: (view: LOGIN_VIEW) => void
  social: SocialLoginProps
  /** The page that asked for the sign-in, unless it is this one. */
  from?: string
}

const signIn = reloadShellAfter(login)

const Login = ({ setCurrentView, social, from }: Props) => {
  const [message, formAction] = useCurrentActionState(withClientFallback(signIn, { state: "error", error: "We could not sign you in. Please try again." }), null, [])

  return (
    <div
      className="original-auth-panel rf-auth-entry"
      data-testid="login-page"
    >
      <header className="rf-auth-intro rf-editorial-masthead" data-rf-accent="section">
        <h1>Sign in</h1>
        <p className="text-prose">Sign in to see your orders and saved addresses.</p>
      </header>
      <div className="rf-auth-form">
        {social.socialError && (
          <SocialNotice tone="error" data-testid="social-error">
            {social.socialError}
          </SocialNotice>
        )}
        {social.pendingLink && (
          <SocialNotice tone="info" data-testid="social-link-notice">
            There is already an account for <strong>{social.pendingLink.email}</strong>. Sign in with its password to
            add {SOCIAL_LABELS[social.pendingLink.provider]} to it. No password yet, or forgotten? Use{" "}
            <button type="button" onClick={() => setCurrentView(LOGIN_VIEW.CLAIM)} className="underline">
              Claim your account
            </button>{" "}
            to set one by email.
          </SocialNotice>
        )}
        {message?.state === "verification_required" && (
          <div
            className="w-full mb-6 min-w-0 rounded-panel border border-hairline bg-panel-raised p-4 text-note text-fg"
            data-testid="login-verification-message"
          >
            We sent a verification link to <strong>{message.email}</strong>.
            Please verify your email, then sign in.
          </div>
        )}
        {!social.pendingLink && (
          <>
            <SocialButtons providers={social.providers} countryCode={social.countryCode} returnTo={social.returnTo} className="w-full" />
            {(social.providers.google || social.providers.apple) && <OrDivider />}
          </>
        )}
        <form className="w-full" action={formAction} ref={keepEntries}>
          {from && <input type="hidden" name="return_to" value={from} />}
          <div className="flex flex-col w-full gap-y-2">
            <Input
              label="Email"
              name="email"
              type="email"
              title="Enter a valid email address."
              autoComplete="email"
              defaultValue={social.pendingLink?.email}
              required
              data-testid="email-input"
            />
            <Input
              key={message?.state === "verification_required" ? "sent" : "password"}
              label="Password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              data-testid="password-input"
            />
          </div>
          <ErrorMessage
            error={message?.state === "error" ? message.error : null}
            data-testid="login-error-message"
          />
          <SubmitButton data-testid="sign-in-button" className="w-full mt-6">
            Sign in
          </SubmitButton>
        </form>
        <div className="rf-auth-alternatives">
          <ActionButton
            variant="outline"
            onClick={() => setCurrentView(LOGIN_VIEW.REGISTER)}
            data-testid="register-button"
          >
            Create account
          </ActionButton>
          <ActionButton
            variant="ghost"
            onClick={() => setCurrentView(LOGIN_VIEW.CLAIM)}
            data-testid="claim-account-button"
          >
            Claim your account
          </ActionButton>
        </div>
        <p className="mt-4 text-note text-fg-muted">
          Ordered without an account?{" "}
          <LocalizedClientLink href="/order/lookup" className="inline-flex min-h-11 items-center font-bold text-fg underline underline-offset-4" data-testid="order-lookup-link">
            Find your order
          </LocalizedClientLink>
        </p>
      </div>
    </div>
  )
}

export default Login
