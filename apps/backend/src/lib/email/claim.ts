import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { ResolverContainer } from "./send"

// "Claim your account" state for imported customers.
//
// An imported customer is one the Convex import created: customer.metadata.legacy_user_id
// (customer-editable, so never enough on its own) AND a loyalty account linked to that
// customer whose legacy_user_id is the same value (written only by the import; customers
// cannot edit loyalty rows). Such a customer has an emailpass identity with a
// random password nobody knows. They have "claimed" the account once they set a password,
// and setting one rewrites provider_identity.provider_metadata, which bumps the provider
// identity's updated_at. The import creates the identity and never touches it again, so
//   unclaimed  <=>  provider_identity.updated_at is within CLAIM_GRACE_MS of created_at.
//
// Our own bookkeeping lives on auth_identity.app_metadata.claim_invite
// ({ sent_at, count }). It is server-side only (customers cannot edit it) and writing it does
// not touch the provider identity, so it cannot make a claimed account look unclaimed.

// The import (and a native registration) writes the provider identity once and never touches it
// again: on the local database every identity has updated_at == created_at exactly.
export const CLAIM_GRACE_MS = 1_000
export const CLAIM_INVITE_KEY = "claim_invite"

type Dict = Record<string, unknown>

function legacyUserIdOf(metadata: Dict | null | undefined): string | null {
  const id = metadata?.legacy_user_id
  if (typeof id === "string" && id.trim() !== "") {
    return id.trim()
  }
  if (typeof id === "number" && Number.isFinite(id)) {
    return String(id)
  }
  return null
}

/** The customer claims a legacy user id in its (customer-editable) metadata. Not proof on its own. */
export function isImportedCustomer(metadata: Dict | null | undefined): boolean {
  return legacyUserIdOf(metadata) !== null
}

export type LoyaltyLink = { id?: string | null; legacy_user_id?: string | null; customer_id?: string | null } | null

/**
 * Server-side proof the import created this customer: the loyalty account linked to it has
 * the same legacy_user_id as the customer's metadata and belongs to this customer.
 */
export function isVerifiedImport(customer: {
  id: string
  metadata?: Dict | null
  loyalty_account?: LoyaltyLink
}): boolean {
  const claimed = legacyUserIdOf(customer.metadata)
  const account = customer.loyalty_account
  return Boolean(
    claimed &&
      account?.id &&
      typeof account.legacy_user_id === "string" &&
      account.legacy_user_id.trim() === claimed &&
      account.customer_id === customer.id
  )
}

function toMs(value: unknown): number | null {
  if (!value) {
    return null
  }
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value))
  return Number.isFinite(ms) ? ms : null
}

export function isUnclaimedIdentity(identity: { created_at?: unknown; updated_at?: unknown }): boolean {
  const created = toMs(identity.created_at)
  const updated = toMs(identity.updated_at)
  if (created === null || updated === null) {
    return false
  }
  return updated - created <= CLAIM_GRACE_MS
}

export type ClaimCandidate = {
  customerId: string
  email: string
  firstName: string | null
  authIdentityId: string
  appMetadata: Dict
  invitedAt: string | null
  inviteCount: number
}

export type ClaimScan = {
  customersScanned: number
  imported: number
  /** Imported and the emailpass identity belongs to this customer. */
  withIdentity: number
  unclaimed: number
  candidates: ClaimCandidate[]
}

export type QueryLike = {
  graph: (args: {
    entity: string
    fields: string[]
    filters?: Dict
    pagination?: Dict
  }) => Promise<{ data: Dict[] }>
}

export function inviteOf(appMetadata: Dict): { sentAt: string | null; count: number } {
  const raw = appMetadata[CLAIM_INVITE_KEY] as { sent_at?: unknown; count?: unknown } | undefined
  return {
    sentAt: typeof raw?.sent_at === "string" ? raw.sent_at : null,
    count: typeof raw?.count === "number" ? raw.count : 0,
  }
}

export type CustomerRow = {
  id: string
  email: string
  first_name?: string | null
  metadata?: Dict | null
  loyalty_account?: LoyaltyLink
}

export const CUSTOMER_FIELDS = [
  "id",
  "email",
  "first_name",
  "metadata",
  "loyalty_account.id",
  "loyalty_account.legacy_user_id",
  "loyalty_account.customer_id",
]
export type IdentityRow = {
  entity_id: string
  created_at?: unknown
  updated_at?: unknown
  auth_identity_id?: string | null
  auth_identity?: { id: string; app_metadata?: Dict | null } | null
}

export const IDENTITY_FIELDS = [
  "entity_id",
  "created_at",
  "updated_at",
  "auth_identity_id",
  "auth_identity.id",
  "auth_identity.app_metadata",
]

export function candidateFrom(customer: CustomerRow, identity: IdentityRow): ClaimCandidate | null {
  const authIdentity = identity.auth_identity
  const appMetadata = (authIdentity?.app_metadata ?? {}) as Dict
  // The identity must actually belong to this customer (never link by email alone).
  if (!authIdentity || appMetadata.customer_id !== customer.id) {
    return null
  }
  // Already got in through Google / Apple (src/lib/social-auth): no claim invite needed.
  if (appMetadata.claimed_via_social) {
    return null
  }
  const invite = inviteOf(appMetadata)
  return {
    customerId: customer.id,
    email: customer.email,
    firstName: customer.first_name ?? null,
    authIdentityId: authIdentity.id,
    appMetadata,
    invitedAt: invite.sentAt,
    inviteCount: invite.count,
  }
}

/** Scans every customer once. Counts are for reporting; candidates are the unclaimed imports. */
export async function scanClaimCandidates(container: ResolverContainer): Promise<ClaimScan> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as QueryLike
  const scan: ClaimScan = { customersScanned: 0, imported: 0, withIdentity: 0, unclaimed: 0, candidates: [] }
  const PAGE = 500

  for (let skip = 0; ; skip += PAGE) {
    const { data } = await query.graph({
      entity: "customer",
      fields: CUSTOMER_FIELDS,
      filters: { has_account: true },
      pagination: { skip, take: PAGE, order: { created_at: "ASC" } },
    })
    const customers = data as unknown as CustomerRow[]
    scan.customersScanned += customers.length
    const imported = customers.filter((c) => c.email && isVerifiedImport(c))
    scan.imported += imported.length

    if (imported.length) {
      const emails = [...new Set(imported.flatMap((c) => [c.email, c.email.toLowerCase()]))]
      const { data: rows } = await query.graph({
        entity: "provider_identity",
        fields: IDENTITY_FIELDS,
        filters: { provider: "emailpass", entity_id: emails },
        pagination: { take: emails.length },
      })
      const byEmail = new Map<string, IdentityRow>()
      for (const row of rows as unknown as IdentityRow[]) {
        byEmail.set(row.entity_id.toLowerCase(), row)
      }
      for (const customer of imported) {
        const identity = byEmail.get(customer.email.toLowerCase())
        if (!identity) {
          continue
        }
        const candidate = candidateFrom(customer, identity)
        if (!candidate) {
          continue
        }
        scan.withIdentity++
        if (isUnclaimedIdentity(identity)) {
          scan.unclaimed++
          scan.candidates.push(candidate)
        }
      }
    }
    if (customers.length < PAGE) {
      break
    }
  }
  return scan
}

/**
 * Looks up one account by email: is it an imported customer who has not claimed yet?
 * Used by the password-reset subscriber to pick the "claim" wording.
 */
export async function lookupAccount(
  container: ResolverContainer,
  email: string
): Promise<{ firstName: string | null; unclaimedImport: boolean; candidate: ClaimCandidate | null }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as QueryLike
  const variants = [...new Set([email, email.toLowerCase()])]
  const { data } = await query.graph({
    entity: "customer",
    fields: CUSTOMER_FIELDS,
    filters: { email: variants, has_account: true },
    pagination: { take: 2 },
  })
  const customer = (data as unknown as CustomerRow[])[0]
  if (!customer) {
    return { firstName: null, unclaimedImport: false, candidate: null }
  }
  const base = { firstName: customer.first_name ?? null }
  if (!isVerifiedImport(customer)) {
    return { ...base, unclaimedImport: false, candidate: null }
  }
  const { data: rows } = await query.graph({
    entity: "provider_identity",
    fields: IDENTITY_FIELDS,
    filters: { provider: "emailpass", entity_id: variants },
    pagination: { take: 2 },
  })
  const identity = (rows as unknown as IdentityRow[])[0]
  if (!identity) {
    return { ...base, unclaimedImport: false, candidate: null }
  }
  const candidate = candidateFrom(customer, identity)
  return {
    ...base,
    unclaimedImport: Boolean(candidate && isUnclaimedIdentity(identity)),
    candidate,
  }
}

/**
 * True when an emailpass identity with this address belongs to an admin user
 * (auth_identity.app_metadata.user_id). Used before sending a staff reset link.
 */
export async function isStaffIdentity(container: ResolverContainer, email: string): Promise<boolean> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as QueryLike
  const variants = [...new Set([email, email.toLowerCase()])]
  const { data: rows } = await query.graph({
    entity: "provider_identity",
    fields: IDENTITY_FIELDS,
    filters: { provider: "emailpass", entity_id: variants },
    pagination: { take: 2 },
  })
  return (rows as unknown as IdentityRow[]).some((row) => {
    const userId = row.auth_identity?.app_metadata?.user_id
    return typeof userId === "string" && userId.trim() !== ""
  })
}

export type EligibilityOptions = {
  now: number
  /** Re-invite people invited more than this many days ago. null = never re-invite. */
  resendAfterDays: number | null
  /** Restrict to one address (smoke test). */
  onlyEmail?: string | null
}

/** Picks who gets a bulk invite: unclaimed, and not invited yet (or not recently). */
export function selectEligible(candidates: ClaimCandidate[], options: EligibilityOptions): ClaimCandidate[] {
  const only = options.onlyEmail?.trim().toLowerCase() || null
  return candidates.filter((c) => {
    if (only && c.email.toLowerCase() !== only) {
      return false
    }
    if (!c.invitedAt) {
      return true
    }
    if (options.resendAfterDays === null) {
      return false
    }
    const sent = Date.parse(c.invitedAt)
    return Number.isFinite(sent) && options.now - sent >= options.resendAfterDays * 86_400_000
  })
}

/** Records that a claim email went out. Keeps customer_id and every other app_metadata key. */
export async function recordClaimInvite(
  container: ResolverContainer,
  candidate: Pick<ClaimCandidate, "authIdentityId" | "appMetadata" | "inviteCount">,
  now: number = Date.now()
): Promise<void> {
  const auth = container.resolve(Modules.AUTH) as {
    updateAuthIdentities: (data: Array<{ id: string; app_metadata: Dict }>) => Promise<unknown>
  }
  await auth.updateAuthIdentities([
    {
      id: candidate.authIdentityId,
      app_metadata: {
        ...candidate.appMetadata,
        [CLAIM_INVITE_KEY]: { sent_at: new Date(now).toISOString(), count: candidate.inviteCount + 1 },
      },
    },
  ])
}
