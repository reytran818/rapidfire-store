import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { handleVerificationRequested, type VerificationRequested } from "../lib/email/welcome"

// Sends Medusa's account email verification link. Dormant: Medusa only emits this event when
// http.authVerificationsPerActor is configured, which it is not (DECISIONS.md "Email verification").
export default async function verifyEmail({ event: { data }, container }: SubscriberArgs<VerificationRequested>) {
  await handleVerificationRequested(container, data)
}

export const config: SubscriberConfig = {
  event: "auth.verification_requested",
  context: { subscriberId: "email-verify" },
}
