import { Modules } from "@medusajs/framework/utils"
import { issueResetToken, sendAccountLinkEmail } from "./account-emails"
import { loadClaimStatus, type ClaimStatus } from "./claim-status"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig } from "./config"
import type { ResolverContainer } from "./send"

// Staff-initiated "claim your account" resend for an imported customer who never set a password (for example
// the customer asked us, or the first email was throttled or lost). It issues a FRESH 15-minute token and sends
// the normal claim email through the same path as the customer's own Forgot password flow, so the existing
// throttle (3 account emails per recipient per hour), the suppression list, the unclaimed-import check and
// idempotency all still apply. It only ever sends to the address on the customer record.

export type ResendOutcome =
  | { result: "sent"; status: ClaimStatus | null }
  | { result: "not_found" }
  | { result: "not_unclaimed"; status: ClaimStatus }
  | { result: "throttled"; status: ClaimStatus | null }
  | { result: "not_sent"; status: ClaimStatus | null; reason: string }

type Locking = { execute<T>(key: string, job: () => Promise<T>, options: { timeout: number; expire: number }): Promise<T> }

async function withCustomerLock<T>(container: ResolverContainer, customerId: string, job: () => Promise<T>): Promise<T> {
  let locking: Locking | null = null
  try {
    locking = container.resolve(Modules.LOCKING) as Locking
  } catch {
    locking = null
  }
  // One resend per customer at a time: a double click waits, then meets the throttle instead of sending twice.
  return locking ? locking.execute(`claim-resend:${customerId}`, job, { timeout: 10, expire: 30 }) : job()
}

export async function resendClaimEmail(
  container: ResolverContainer,
  customerId: string,
  options: { now?: number; config?: EmailRuntimeConfig } = {}
): Promise<ResendOutcome> {
  const now = options.now ?? Date.now()
  const config = options.config ?? loadEmailRuntimeConfig()
  return withCustomerLock(container, customerId, async () => {
    const loaded = await loadClaimStatus(container, customerId, now)
    if (!loaded) return { result: "not_found" }
    if (loaded.status.state !== "unclaimed") return { result: "not_unclaimed", status: loaded.status }
    if (loaded.status.throttled) return { result: "throttled", status: loaded.status }

    const token = await issueResetToken(container, loaded.email, "customer")
    const sent = await sendAccountLinkEmail(
      container,
      { email: loaded.email, token, actor: "customer", kind: "claim", trigger: "staff.claim_resend" },
      config
    )
    let after: ClaimStatus | null = null
    try {
      after = (await loadClaimStatus(container, customerId, Date.now()))?.status ?? null
    } catch {
      // Preserve the confirmed send outcome. Unavailable status grants no resend permission.
    }
    if (sent.status === "sent") return { result: "sent", status: after }
    if (sent.status === "skipped" && sent.reason === "throttled") return { result: "throttled", status: after }
    return { result: "not_sent", status: after, reason: sent.reason }
  })
}
