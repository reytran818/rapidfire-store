import { assertIngestionAllowed } from "../data-requests/erasure-state"
import { withDataWriteLock } from "../data-requests/writer-guard"
import { createCustomerAccountWorkflow } from "@medusajs/core-flows"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { isUnclaimedIdentity, isVerifiedImport } from "../email/claim"
import type { LoyaltyLink } from "../email/claim"
import type { ResolverContainer } from "../email/send"
import { isSocialProvider } from "./config"
import type { SocialProvider } from "./config"
import {
  canLinkWithProof,
  canUnlink,
  decideSignIn,
  linkCodeMatches,
  newLinkCode,
  normalizeEmail,
} from "./linking"
import type { ExistingCustomer } from "./linking"

type Dict = Record<string, unknown>

type ProviderIdentityRow = {
  id: string
  provider: string
  entity_id: string
  user_metadata?: Dict | null
  created_at?: unknown
  updated_at?: unknown
}

type AuthIdentityRow = {
  id: string
  app_metadata?: Dict | null
  provider_identities?: ProviderIdentityRow[]
}

type AuthModuleLike = {
  retrieveAuthIdentity: (id: string, config?: Dict) => Promise<AuthIdentityRow>
  listAuthIdentities: (filters: Dict, config?: Dict) => Promise<AuthIdentityRow[]>
  updateAuthIdentities: (data: Array<{ id: string; app_metadata: Dict }> | { id: string; app_metadata: Dict }) => Promise<unknown>
  deleteAuthIdentities: (ids: string[]) => Promise<unknown>
}

export type SocialIdentity = {
  authIdentityId: string
  provider: SocialProvider
  subject: string
  /** Lower-cased, verified by the provider; null when the provider gave none. */
  email: string | null
  emailVerified: boolean
  givenName: string | null
  familyName: string | null
  isPrivateRelay: boolean
  customerId: string | null
  appMetadata: Dict
}

function authModule(container: ResolverContainer): AuthModuleLike {
  return container.resolve(Modules.AUTH) as AuthModuleLike
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function toSocialIdentity(row: AuthIdentityRow): SocialIdentity | null {
  const identities = row.provider_identities ?? []
  // A social sign-in identity has exactly one provider identity, and it is google or apple. This is
  // what keeps an emailpass (attacker-registrable) identity from ever passing through these routes.
  if (identities.length !== 1 || !isSocialProvider(identities[0].provider)) {
    return null
  }
  const meta = (identities[0].user_metadata ?? {}) as Dict
  const email = str(meta.email)
  const appMetadata = (row.app_metadata ?? {}) as Dict
  return {
    authIdentityId: row.id,
    provider: identities[0].provider,
    subject: identities[0].entity_id,
    email: email ? normalizeEmail(email) : null,
    // The Google provider only creates identities for verified emails; Apple's stores the flag.
    emailVerified: Boolean(email) && meta.email_verified !== false,
    givenName: str(meta.given_name),
    familyName: str(meta.family_name),
    isPrivateRelay: meta.is_private_email === true,
    customerId: str(appMetadata.customer_id),
    appMetadata,
  }
}

export async function readSocialIdentity(
  container: ResolverContainer,
  authIdentityId: string
): Promise<SocialIdentity | null> {
  try {
    const row = await authModule(container).retrieveAuthIdentity(authIdentityId, {
      relations: ["provider_identities"],
    })
    return toSocialIdentity(row)
  } catch {
    return null
  }
}

type CustomerRow = {
  id: string
  email: string
  first_name?: string | null
  metadata?: Dict | null
  loyalty_account?: LoyaltyLink
}

const CUSTOMER_FIELDS = [
  "id",
  "email",
  "first_name",
  "metadata",
  "loyalty_account.id",
  "loyalty_account.legacy_user_id",
  "loyalty_account.customer_id",
]

/** Escapes the LIKE wildcards and the escape character, so an email is matched literally by ILIKE. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`)
}

async function findAccountsByEmail(container: ResolverContainer, email: string): Promise<CustomerRow[]> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (args: Dict) => Promise<{ data: Dict[] }>
  }
  const wanted = normalizeEmail(email)
  const { data } = await query.graph({
    entity: "customer",
    fields: CUSTOMER_FIELDS,
    // A literal, case-insensitive match (wildcards escaped), so look-alike addresses cannot match or
    // crowd the real one out; no limit, because every case variant must be seen to detect a conflict.
    filters: { email: { $ilike: escapeLike(wanted) }, has_account: true },
    pagination: { take: null },
  })
  return (data as unknown as CustomerRow[]).filter((c) => c.email && normalizeEmail(c.email) === wanted)
}

async function identitiesOfCustomer(container: ResolverContainer, customerId: string): Promise<AuthIdentityRow[]> {
  return authModule(container).listAuthIdentities(
    { app_metadata: { customer_id: customerId } },
    { relations: ["provider_identities"], take: 20 }
  )
}

type CustomerFacts = {
  linkedProviders: SocialProvider[]
  hasVerifiedSocialIdentity: boolean
  hasUsablePassword: boolean
  unclaimedImport: boolean
}

function factsFor(customer: CustomerRow, identities: AuthIdentityRow[]): CustomerFacts {
  const email = normalizeEmail(customer.email)
  const linked: SocialProvider[] = []
  let verifiedSocial = false
  let passwordIdentity: ProviderIdentityRow | null = null
  for (const row of identities) {
    const pis = row.provider_identities ?? []
    const social = toSocialIdentity(row)
    if (social) {
      linked.push(social.provider)
      if (social.emailVerified && social.email === email) {
        verifiedSocial = true
      }
    } else {
      passwordIdentity ??= pis.find((pi) => pi.provider === "emailpass") ?? null
    }
  }
  const imported = isVerifiedImport({
    id: customer.id,
    metadata: customer.metadata,
    loyalty_account: customer.loyalty_account,
  })
  const unclaimedImport = Boolean(imported && passwordIdentity && isUnclaimedIdentity(passwordIdentity))
  return {
    linkedProviders: linked,
    hasVerifiedSocialIdentity: verifiedSocial,
    // An unclaimed import's emailpass password is random: nobody can sign in with it.
    hasUsablePassword: Boolean(passwordIdentity) && !unclaimedImport,
    unclaimedImport,
  }
}

export type SocialSignInResult =
  | { status: "signed_in"; customerId: string; created: boolean; linked: "unclaimed_import" | "verified_social" | null }
  | {
      status: "link_required"
      provider: SocialProvider
      email: string
      authIdentityId: string
      linkCode: string
    }
  | { status: "conflict" }
  | { status: "rejected" }

function fail(message: string): never {
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message)
}

async function setCustomerOnIdentity(
  container: ResolverContainer,
  identity: SocialIdentity,
  customerId: string
): Promise<void> {
  const { pending_link: _dropped, ...rest } = identity.appMetadata
  await authModule(container).updateAuthIdentities([
    { id: identity.authIdentityId, app_metadata: { ...rest, customer_id: customerId } },
  ])
}

/**
 * Finishes a provider callback: the identity the provider verified either already has a customer
 * (returning shopper), or gets one created, or is linked automatically, or must prove control of the
 * existing account first. See linking.ts for why.
 */
export async function completeSocialSignIn(
  container: ResolverContainer,
  authIdentityId: string,
  options: { connect?: boolean } = {}
): Promise<SocialSignInResult> {
  return withDataWriteLock(container, () => completeSocialSignInUnlocked(container, authIdentityId, options))
}

async function completeSocialSignInUnlocked(
  container: ResolverContainer,
  authIdentityId: string,
  options: { connect?: boolean } = {}
): Promise<SocialSignInResult> {
  const identity = await readSocialIdentity(container, authIdentityId)
  if (!identity) {
    return { status: "rejected" }
  }
  try {
    await assertIngestionAllowed(container, { customer_id: identity.customerId, email: identity.email })
  } catch {
    return { status: "rejected" }
  }
  if (options.connect) {
    // "Connect Google/Apple" from a signed-in account: this never signs anyone in, creates a customer
    // or links on its own. It only issues the one-time code that /store/social-auth/link needs, and
    // an identity that already belongs to a customer cannot be connected again.
    if (identity.customerId || !identity.email || !identity.emailVerified) {
      return { status: "rejected" }
    }
    return issueLinkCode(container, identity)
  }
  if (identity.customerId) {
    return { status: "signed_in", customerId: identity.customerId, created: false, linked: null }
  }

  const matches = identity.email && identity.emailVerified ? await findAccountsByEmail(container, identity.email) : []
  const existing: ExistingCustomer[] = []
  for (const customer of matches) {
    try {
      await assertIngestionAllowed(container, { customer_id: customer.id, email: customer.email, legacy_user_id: customer.loyalty_account?.legacy_user_id })
    } catch {
      return { status: "rejected" }
    }
    const facts = factsFor(customer, await identitiesOfCustomer(container, customer.id))
    existing.push({
      id: customer.id,
      email: customer.email,
      unclaimedImport: facts.unclaimedImport,
      hasVerifiedSocialIdentity: facts.hasVerifiedSocialIdentity,
      linkedProviders: facts.linkedProviders,
    })
  }

  const decision = decideSignIn({
    provider: identity.provider,
    email: identity.email,
    emailVerified: identity.emailVerified,
    matches: existing,
  })

  switch (decision.action) {
    case "reject":
      return { status: "rejected" }
    case "conflict":
      return { status: "conflict" }
    case "create": {
      const workflow = createCustomerAccountWorkflow(container as never)
      const { result } = await workflow.run({
        input: {
          authIdentityId: identity.authIdentityId,
          customerData: {
            email: identity.email!,
            first_name: identity.givenName ?? undefined,
            last_name: identity.familyName ?? undefined,
          },
        },
      })
      return { status: "signed_in", customerId: (result as { id: string }).id, created: true, linked: null }
    }
    case "link": {
      await setCustomerOnIdentity(container, identity, decision.customerId)
      if (decision.reason === "unclaimed_import") {
        await markImportClaimedViaSocial(container, decision.customerId)
      }
      return { status: "signed_in", customerId: decision.customerId, created: false, linked: decision.reason }
    }
    case "require_proof":
      return issueLinkCode(container, identity)
  }
}

async function issueLinkCode(container: ResolverContainer, identity: SocialIdentity): Promise<SocialSignInResult> {
  const { code, pending } = newLinkCode()
  await authModule(container).updateAuthIdentities([
    { id: identity.authIdentityId, app_metadata: { ...identity.appMetadata, pending_link: pending } },
  ])
  return {
    status: "link_required",
    provider: identity.provider,
    email: identity.email!,
    authIdentityId: identity.authIdentityId,
    linkCode: code,
  }
}

/** The bulk claim-email sender skips customers who already got in through Google or Apple. */
export const CLAIMED_VIA_SOCIAL_KEY = "claimed_via_social"

async function markImportClaimedViaSocial(container: ResolverContainer, customerId: string): Promise<void> {
  const auth = authModule(container)
  for (const row of await identitiesOfCustomer(container, customerId)) {
    if (row.provider_identities?.some((pi) => pi.provider === "emailpass")) {
      await auth.updateAuthIdentities([
        {
          id: row.id,
          app_metadata: { ...(row.app_metadata ?? {}), [CLAIMED_VIA_SOCIAL_KEY]: new Date().toISOString() },
        },
      ])
    }
  }
}

export type LinkWithProofResult =
  | { ok: true; provider: SocialProvider }
  | { ok: false; reason: "invalid_link" | "email_mismatch" | "provider_already_linked" }

/**
 * Attaches a pending social identity to the customer who is signed in (they just proved control of
 * the account with its password). Needs the one-time code only the browser that started the sign-in holds.
 */
export async function linkPendingIdentity(
  container: ResolverContainer,
  input: { customerId: string; authIdentityId: string; code: string }
): Promise<LinkWithProofResult> {
  return withDataWriteLock(container, () => linkPendingIdentityUnlocked(container, input))
}

async function linkPendingIdentityUnlocked(
  container: ResolverContainer,
  input: { customerId: string; authIdentityId: string; code: string }
): Promise<LinkWithProofResult> {
  const identity = await readSocialIdentity(container, input.authIdentityId)
  if (!identity || identity.customerId || !linkCodeMatches(identity.appMetadata.pending_link, input.code)) {
    return { ok: false, reason: "invalid_link" }
  }
  try {
    await assertIngestionAllowed(container, { customer_id: input.customerId, email: identity.email })
  } catch {
    return { ok: false, reason: "invalid_link" }
  }
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (args: Dict) => Promise<{ data: Dict[] }>
  }
  const { data } = await query.graph({
    entity: "customer",
    fields: CUSTOMER_FIELDS,
    filters: { id: input.customerId },
  })
  const customer = (data as unknown as CustomerRow[])[0]
  if (!customer) {
    return { ok: false, reason: "invalid_link" }
  }
  const facts = factsFor(customer, await identitiesOfCustomer(container, customer.id))
  const verdict = canLinkWithProof({
    provider: identity.provider,
    identityEmail: identity.emailVerified ? identity.email : null,
    customerEmail: customer.email,
    customerLinkedProviders: facts.linkedProviders,
  })
  if (!verdict.ok) {
    return { ok: false, reason: verdict.reason }
  }
  await setCustomerOnIdentity(container, identity, customer.id)
  return { ok: true, provider: identity.provider }
}

export type SignInMethodsView = {
  has_password: boolean
  providers: Array<{ provider: SocialProvider; email: string | null; private_relay: boolean; can_unlink: boolean }>
}

export async function listSignInMethods(container: ResolverContainer, customerId: string): Promise<SignInMethodsView> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (args: Dict) => Promise<{ data: Dict[] }>
  }
  const { data } = await query.graph({ entity: "customer", fields: CUSTOMER_FIELDS, filters: { id: customerId } })
  const customer = (data as unknown as CustomerRow[])[0]
  if (!customer) {
    return { has_password: false, providers: [] }
  }
  const rows = await identitiesOfCustomer(container, customerId)
  const facts = factsFor(customer, rows)
  const providers = rows
    .map(toSocialIdentity)
    .filter((s): s is SocialIdentity => s !== null)
    .map((s) => ({
      provider: s.provider,
      email: s.email,
      private_relay: s.isPrivateRelay,
      can_unlink: canUnlink({ hasUsablePassword: facts.hasUsablePassword, linkedProviders: facts.linkedProviders }, s.provider),
    }))
  return { has_password: facts.hasUsablePassword, providers }
}

type LockingLike = { execute: <T>(keys: string | string[], job: () => Promise<T>, args?: { timeout?: number }) => Promise<T> }

/** Removes a linked provider. Refuses when it would leave the customer with no way to sign in. */
export async function unlinkProvider(
  container: ResolverContainer,
  customerId: string,
  provider: SocialProvider
): Promise<void> {
  // Check and delete run under one lock per customer: two simultaneous unlinks (Google and Apple) would
  // otherwise each see the other provider as the remaining method and both delete.
  let locking: LockingLike | null = null
  try {
    locking = container.resolve(Modules.LOCKING) as LockingLike
  } catch {
    locking = null
  }
  const run = () => unlinkProviderUnlocked(container, customerId, provider)
  if (locking) {
    await locking.execute(`social-unlink:${customerId}`, run, { timeout: 15 })
  } else {
    await run()
  }
}

async function unlinkProviderUnlocked(
  container: ResolverContainer,
  customerId: string,
  provider: SocialProvider
): Promise<void> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (args: Dict) => Promise<{ data: Dict[] }>
  }
  const { data } = await query.graph({ entity: "customer", fields: CUSTOMER_FIELDS, filters: { id: customerId } })
  const customer = (data as unknown as CustomerRow[])[0]
  if (!customer) {
    fail("Customer not found")
  }
  const rows = await identitiesOfCustomer(container, customerId)
  const facts = factsFor(customer, rows)
  if (!canUnlink({ hasUsablePassword: facts.hasUsablePassword, linkedProviders: facts.linkedProviders }, provider)) {
    fail(
      facts.linkedProviders.includes(provider)
        ? "This is your only way to sign in. Set a password or link another sign-in method first."
        : "That sign-in method is not linked to your account."
    )
  }
  const targets = rows.filter((row) => toSocialIdentity(row)?.provider === provider).map((row) => row.id)
  await authModule(container).deleteAuthIdentities(targets)
}

/**
 * True when the auth identity behind this request belongs to Google or Apple (by the token's provider
 * or by the identity's own provider identities). Used to keep core POST /store/customers, which takes
 * the email from the request body, away from social identities: their customer is created only by
 * completeSocialSignIn, with the provider-verified email.
 */
export async function isSocialAuthIdentity(
  container: ResolverContainer,
  authIdentityId: string | undefined,
  tokenProvider?: string
): Promise<boolean> {
  if (isSocialProvider(tokenProvider)) {
    return true
  }
  if (!authIdentityId) {
    return false
  }
  try {
    const row = await authModule(container).retrieveAuthIdentity(authIdentityId, {
      relations: ["provider_identities"],
    })
    return (row.provider_identities ?? []).some((pi) => isSocialProvider(pi.provider))
  } catch {
    // Unknown identity: let the core route fail it.
    return false
  }
}
