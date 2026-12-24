"use client"

import { useCurrentActionState } from "@lib/hooks/use-current-action-state"

import { withClientFallback } from "@lib/util/client-action"

import { unlinkSignInMethod } from "@lib/data/social-auth"
import { SOCIAL_LABELS } from "@lib/social/shared"
import type { SignInMethodsView, SocialProvider, SocialProviderFlags } from "@lib/social/shared"
import { SubmitButton } from "@modules/checkout/components/submit-button"
import SocialButtons from "@modules/account/components/social-buttons"

type Props = {
  methods: SignInMethodsView
  providers: SocialProviderFlags
  countryCode: string
}

function UnlinkForm({ provider, label }: { provider: SocialProvider; label: string }) {
  const [state, formAction] = useCurrentActionState(withClientFallback(unlinkSignInMethod, { ok: false, message: "We could not unlink that sign-in method. Please try again." }), null, [])
  return (
    <form action={formAction} className="flex min-w-0 flex-col items-start gap-y-1 desktop:items-end">
      <input type="hidden" name="provider" value={provider} />
      <SubmitButton variant="secondary" size="small" className="min-h-11" data-testid={`unlink-${provider}`}>
        <span aria-hidden="true">Unlink</span>
        <span className="sr-only">Unlink {label}</span>
      </SubmitButton>
      {state && !state.ok && (
        <span role="alert" className="text-small-regular text-danger" data-testid="unlink-error">
          {state.message}
        </span>
      )}
    </form>
  )
}

/**
 * Profile > Sign-in methods: the password, and any linked Google / Apple identity. A provider can be
 * unlinked only while another way to sign in remains (the backend enforces it; the button is simply
 * not offered otherwise). Providers that are enabled but not linked can be connected, which keeps
 * the same email address as the account.
 */
export default function SignInMethods({ methods, providers, countryCode }: Props) {
  const linked = new Set(methods.providers.map((p) => p.provider))
  const connectable: SocialProviderFlags = {
    google: providers.google && !linked.has("google"),
    apple: providers.apple && !linked.has("apple"),
  }
  const canConnect = connectable.google || connectable.apple

  return (
    <section aria-labelledby="sign-in-methods-heading" data-testid="sign-in-methods">
      <h2 id="sign-in-methods-heading" className="text-base-semi uppercase text-small-regular mb-2">
        Sign-in methods
      </h2>
      <ul className="flex flex-col divide-y divide-hairline border-y border-hairline">
        <li className="flex items-center justify-between py-3" data-testid="method-password">
          <div className="flex flex-col">
            <span className="font-semibold">Email and password</span>
            <span className="text-small-regular text-ui-fg-subtle">
              {methods.has_password
                ? "You can sign in with your password."
                : "No password is set. You sign in with a connected account."}
            </span>
          </div>
        </li>
        {methods.providers.map((p) => (
          <li key={p.provider} className="flex flex-wrap items-center justify-between gap-3 py-4" data-testid={`method-${p.provider}`}>
            <div className="flex flex-col">
              <span className="font-semibold">{SOCIAL_LABELS[p.provider]}</span>
              <span className="text-small-regular text-ui-fg-subtle">
                {p.private_relay ? "Signed in with a hidden email address." : p.email ?? "Linked"}
              </span>
            </div>
            {p.can_unlink ? (
              <UnlinkForm provider={p.provider} label={SOCIAL_LABELS[p.provider]} />
            ) : (
              <span className="max-w-xs text-note text-fg-muted">
                Your only way to sign in. Connect another sign-in method to unlink it.
              </span>
            )}
          </li>
        ))}
      </ul>
      {canConnect && (
        <div className="mt-4 max-w-[320px]">
          <SocialButtons
            providers={connectable}
            countryCode={countryCode}
            mode="connect"
            returnTo={`/${countryCode}/account/profile`}
          />
        </div>
      )}
    </section>
  )
}
