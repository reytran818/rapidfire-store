import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import type { SocialProvider } from "./config"

// Account-linking rules for Google / Apple sign-in. Pure functions, no Medusa runtime, so the
// security-critical decisions are unit tested. Why these rules (DECISIONS.md "Social sign-in never
// links by email alone"):
//
// Medusa does not verify emails for emailpass accounts. Anyone can register an emailpass account for
// ANY address and have a customer record for it. If a later Google/Apple sign-in were attached to that
// customer just because the email matches, the attacker who registered first (and knows the password)
// would keep access after the real owner "claims" the account (pre-account-takeover). So an existing
// customer is only linked automatically when no one but the mailbox owner can have set it up:
//   1. an imported customer who never set a password (only the import wrote that identity), or
//   2. a customer that already has a linked Google/Apple identity with the same verified email
//      (the customer record was created or claimed by proving the mailbox; Medusa only refuses a second
//      account with the identical spelling of the email, so a look-alike casing may exist, and the case-insensitive
//      lookup turns that into a "conflict" instead of a link).
// Anything else must first sign in with the existing password (or finish the reset / claim email),
// which proves the shopper controls the existing account; only then is the identity linked.

export type ExistingCustomer = {
  id: string
  email: string
  /** Imported from the old store and the emailpass password was never set. */
  unclaimedImport: boolean
  /** Already has a linked social identity whose verified email is this customer's email. */
  hasVerifiedSocialIdentity: boolean
  /** Social providers already linked to this customer. */
  linkedProviders: SocialProvider[]
}

export type SignInDecision =
  | { action: "create" }
  | { action: "link"; customerId: string; reason: "unclaimed_import" | "verified_social" }
  | { action: "require_proof"; customerId: string }
  | { action: "conflict" }
  | { action: "reject"; reason: "no_verified_email" }

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

/**
 * What to do with a social identity that has no customer yet.
 * `matches` are the customers with an account whose email equals the provider's verified email,
 * compared case-insensitively.
 */
export function decideSignIn(input: {
  provider: SocialProvider
  email: string | null | undefined
  emailVerified: boolean
  matches: ExistingCustomer[]
}): SignInDecision {
  if (!input.email || !input.emailVerified) {
    return { action: "reject", reason: "no_verified_email" }
  }
  if (input.matches.length === 0) {
    return { action: "create" }
  }
  if (input.matches.length > 1) {
    // Two customers whose emails differ only by case: never guess which one the shopper means.
    return { action: "conflict" }
  }
  const customer = input.matches[0]
  if (customer.linkedProviders.includes(input.provider)) {
    // Another Google (or Apple) identity already belongs to this customer, e.g. a re-created Google
    // account. Not obviously the same person: ask for proof instead of adding a second one silently.
    return { action: "require_proof", customerId: customer.id }
  }
  if (customer.unclaimedImport) {
    return { action: "link", customerId: customer.id, reason: "unclaimed_import" }
  }
  if (customer.hasVerifiedSocialIdentity) {
    return { action: "link", customerId: customer.id, reason: "verified_social" }
  }
  return { action: "require_proof", customerId: customer.id }
}

/**
 * Linking after the shopper proved control of the existing account (signed in with its password).
 * The provider's verified email must still equal the account's email: that keeps a pending identity
 * from being attached to somebody else's logged-in account (login CSRF), and a private-relay Apple
 * address, which never equals a real mailbox, can only create its own account.
 */
export function canLinkWithProof(input: {
  provider: SocialProvider
  identityEmail: string | null | undefined
  customerEmail: string
  customerLinkedProviders: SocialProvider[]
}): { ok: true } | { ok: false; reason: "email_mismatch" | "provider_already_linked" } {
  if (!input.identityEmail || normalizeEmail(input.identityEmail) !== normalizeEmail(input.customerEmail)) {
    return { ok: false, reason: "email_mismatch" }
  }
  if (input.customerLinkedProviders.includes(input.provider)) {
    return { ok: false, reason: "provider_already_linked" }
  }
  return { ok: true }
}

export type SignInMethods = {
  /** emailpass identity exists and its password is one a person can know (not an unclaimed import's random one). */
  hasUsablePassword: boolean
  linkedProviders: SocialProvider[]
}

/** A provider may be unlinked only if another way to sign in remains. */
export function canUnlink(methods: SignInMethods, provider: SocialProvider): boolean {
  if (!methods.linkedProviders.includes(provider)) {
    return false
  }
  const others = methods.linkedProviders.filter((p) => p !== provider).length
  return others + (methods.hasUsablePassword ? 1 : 0) > 0
}

// One-time link code. The storefront keeps it in an httpOnly cookie next to the identity id; the
// backend stores only its hash (on the social identity's app_metadata) with an expiry.
export const LINK_CODE_TTL_MS = 60 * 60 * 1000

export type PendingLink = { hash: string; expires_at: number }

export function newLinkCode(now = Date.now()): { code: string; pending: PendingLink } {
  const code = randomBytes(32).toString("base64url")
  return { code, pending: { hash: hashLinkCode(code), expires_at: now + LINK_CODE_TTL_MS } }
}

export function hashLinkCode(code: string): string {
  return createHash("sha256").update(code).digest("hex")
}

export function linkCodeMatches(pending: unknown, code: unknown, now = Date.now()): boolean {
  if (typeof code !== "string" || !code || !pending || typeof pending !== "object") {
    return false
  }
  const { hash, expires_at } = pending as Partial<PendingLink>
  if (typeof hash !== "string" || typeof expires_at !== "number" || expires_at < now) {
    return false
  }
  const a = Buffer.from(hash)
  const b = Buffer.from(hashLinkCode(code))
  return a.length === b.length && timingSafeEqual(a, b)
}
