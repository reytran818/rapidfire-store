import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { handlePasswordReset, type PasswordResetEvent } from "../lib/email/account-emails"

// Claim-your-account (imported customers) and password reset emails. The token is single use
// and valid for 15 minutes. Never throws; see src/lib/email/send.ts.
export default async function authPasswordResetEmail({
  event: { data },
  container,
}: SubscriberArgs<PasswordResetEvent>) {
  await handlePasswordReset(container, data)
}

export const config: SubscriberConfig = {
  event: "auth.password_reset",
  context: { subscriberId: "email-auth-password-reset" },
}
