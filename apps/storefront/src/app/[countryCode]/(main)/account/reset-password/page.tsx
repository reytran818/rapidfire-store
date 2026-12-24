import { Metadata } from "next"

import ResetPassword from "@modules/account/components/reset-password"
import LocalizedClientLink from "@modules/common/components/localized-client-link"

export const metadata: Metadata = {
  title: "Set your password",
  description: "Set a password for your Rapid Fire account.",
  robots: { index: false, follow: false },
}

type Props = {
  searchParams: Promise<{ token?: string; email?: string }>
}

// /us/account/reset-password?token=...&email=...
// Reached from the "Claim your account" email (and the usual forgot-password
// email). Lives outside the account (portal) group on purpose: it must render
// for signed-out visitors without the dashboard / login slots.
export default async function ResetPasswordPage({ searchParams }: Props) {
  const { token, email } = await searchParams

  return (
    <div className="original-account flex-1" data-testid="reset-password-container" data-clarity-mask="True">
      <div className="content-container flex justify-center py-8 desktop:py-12">
        {token && email ? (
          <ResetPassword token={token} email={email} />
        ) : (
          <div
            className="original-auth-panel rf-auth-reset"
            data-testid="reset-password-invalid"
          >
            <h1 className="font-display">This link is incomplete</h1>
            <p className="text-prose text-fg-muted">
              The password link is missing information. Open the link from your
              email again, or request a new one.
            </p>
            <LocalizedClientLink
              href="/account?view=claim"
              className="mt-4 w-fit text-action-text underline underline-offset-4"
            >
              Request a new link
            </LocalizedClientLink>
          </div>
        )}
      </div>
    </div>
  )
}
