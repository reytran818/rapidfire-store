import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { CLAIM_TEMPLATE, PASSWORD_RESET_TEMPLATE } from "../../modules/email/templates"
import {
  CUSTOMER_FIELDS,
  IDENTITY_FIELDS,
  inviteOf,
  isUnclaimedIdentity,
  isVerifiedImport,
  type CustomerRow,
  type IdentityRow,
  type QueryLike,
} from "./claim"
import { maskEmail } from "./marketing-rules"
import type { ResolverContainer } from "./send"
import { HOUR_MS, THROTTLES } from "./throttle"

// Read-only "claim status" for the order desk and account help: has this imported customer claimed the account,
// when was the last claim or reset email sent, and is the per-recipient hourly limit holding the next one back.
// Medusa's reset request answers 201 whether or not an email goes out, so a throttled customer sees nothing.
// Shows no name, no full address and no token.

export type ClaimState =
  /** Not a verified import: ordinary Forgot password applies. */
  | "not_imported"
  /** Verified import with no emailpass login on this customer's address. */
  | "no_login"
  /** Verified import that never set a password: needs a claim email. */
  | "unclaimed"
  /** Verified import that has set a password (or signed in with Google or Apple). */
  | "claimed"

export type ClaimStatus = {
  customer_id: string
  state: ClaimState
  email_masked: string
  /** Latest claim email that went out (our bookkeeping or the notification log), ISO. */
  last_claim_sent_at: string | null
  /** Latest claim or reset email of any kind in the log, ISO. */
  last_account_email_at: string | null
  /** Claim or reset emails to this address in the last hour (counted like the real limiter: pending or success). */
  emails_last_hour: number
  throttle_limit: number
  /** True when the next claim or reset email would be refused by the hourly limit. */
  throttled: boolean
  /** When the limit frees up, ISO; null when not throttled. */
  throttle_clears_at: string | null
  /** A staff resend can be issued now (unclaimed, with a login, not throttled). */
  can_resend: boolean
}

export type ClaimStatusInput = {
  customerId: string
  email: string
  verifiedImport: boolean
  hasLogin: boolean
  unclaimedIdentity: boolean
  claimedViaSocial: boolean
  inviteSentAt: string | null
  /** created_at of claim and reset notifications to this address in the last hour (pending or success). */
  recentAccountEmailTimes: number[]
  /** Latest successful claim and any account email times seen, ms. */
  lastClaimNotificationAt: number | null
  lastAccountNotificationAt: number | null
  now: number
}

const iso = (ms: number | null) => (ms === null || !Number.isFinite(ms) ? null : new Date(ms).toISOString())

export function deriveClaimStatus(input: ClaimStatusInput): ClaimStatus {
  const limit = THROTTLES.accountLinkPerRecipient
  const window = input.recentAccountEmailTimes.filter((t) => t > input.now - HOUR_MS).sort((a, b) => a - b)
  const throttled = window.length >= limit
  // The limiter counts rows from the last hour: once the (n - limit + 1)th oldest ages out, one more is allowed.
  const clearsAt = throttled ? window[window.length - limit] + HOUR_MS : null

  let state: ClaimState = "not_imported"
  if (input.verifiedImport) {
    if (!input.hasLogin) state = "no_login"
    else if (input.claimedViaSocial || !input.unclaimedIdentity) state = "claimed"
    else state = "unclaimed"
  }
  const invite = input.inviteSentAt ? Date.parse(input.inviteSentAt) : Number.NaN
  const lastClaim = Math.max(Number.isFinite(invite) ? invite : -Infinity, input.lastClaimNotificationAt ?? -Infinity)
  const lastAny = Math.max(lastClaim, input.lastAccountNotificationAt ?? -Infinity)
  return {
    customer_id: input.customerId,
    state,
    email_masked: maskEmail(input.email),
    last_claim_sent_at: iso(Number.isFinite(lastClaim) ? lastClaim : null),
    last_account_email_at: iso(Number.isFinite(lastAny) ? lastAny : null),
    emails_last_hour: window.length,
    throttle_limit: limit,
    throttled,
    throttle_clears_at: iso(clearsAt),
    can_resend: state === "unclaimed" && !throttled,
  }
}

type NotificationRow = { created_at?: Date | string | null; template?: string | null }
type NotificationLister = {
  listNotifications: (filters: Record<string, unknown>, config?: Record<string, unknown>) => Promise<NotificationRow[]>
}

const ms = (value: Date | string | null | undefined) => {
  const t = value ? new Date(value).getTime() : Number.NaN
  return Number.isFinite(t) ? t : null
}

/** Loads one customer's claim status. Returns null when there is no such customer. */
export async function loadClaimStatus(
  container: ResolverContainer,
  customerId: string,
  now: number = Date.now()
): Promise<{ status: ClaimStatus; email: string } | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as QueryLike
  const { data } = await query.graph({
    entity: "customer",
    fields: CUSTOMER_FIELDS,
    filters: { id: customerId },
    pagination: { take: 1 },
  })
  const customer = (data as unknown as CustomerRow[])[0]
  if (!customer || !customer.email) {
    return null
  }
  const email = customer.email
  const variants = [...new Set([email, email.toLowerCase()])]
  const verified = isVerifiedImport(customer)

  let identity: IdentityRow | null = null
  if (verified) {
    const { data: rows } = await query.graph({
      entity: "provider_identity",
      fields: IDENTITY_FIELDS,
      filters: { provider: "emailpass", entity_id: variants },
      pagination: { take: 2 },
    })
    identity = (rows as unknown as IdentityRow[])[0] ?? null
  }
  // The identity must belong to this customer (never link by email alone).
  const appMetadata = (identity?.auth_identity?.app_metadata ?? {}) as Record<string, unknown>
  const ours = Boolean(identity && appMetadata.customer_id === customer.id)

  const notifications = container.resolve(Modules.NOTIFICATION) as NotificationLister
  const to = email.trim().toLowerCase()
  // A failed history read must fail the status read, never prove that resending is allowed.
  const [hour, latestClaim, latestAny] = await Promise.all([
    notifications.listNotifications(
      { to, template: [CLAIM_TEMPLATE, PASSWORD_RESET_TEMPLATE], status: ["pending", "success"], created_at: { $gte: new Date(now - HOUR_MS) } },
      { select: ["id", "created_at"], take: 50 }
    ),
    notifications.listNotifications(
      { to, template: CLAIM_TEMPLATE, status: "success" },
      { select: ["id", "created_at"], order: { created_at: "DESC" }, take: 1 }
    ),
    notifications.listNotifications(
      { to, template: [CLAIM_TEMPLATE, PASSWORD_RESET_TEMPLATE], status: "success" },
      { select: ["id", "created_at"], order: { created_at: "DESC" }, take: 1 }
    ),
  ])

  const status = deriveClaimStatus({
    customerId: customer.id,
    email,
    verifiedImport: verified,
    hasLogin: ours,
    unclaimedIdentity: ours && identity ? isUnclaimedIdentity(identity) : false,
    claimedViaSocial: Boolean(appMetadata.claimed_via_social),
    inviteSentAt: ours ? inviteOf(appMetadata).sentAt : null,
    recentAccountEmailTimes: hour.map((r) => ms(r.created_at)).filter((t): t is number => t !== null),
    lastClaimNotificationAt: ms(latestClaim[0]?.created_at),
    lastAccountNotificationAt: ms(latestAny[0]?.created_at),
    now,
  })
  return { status, email }
}
