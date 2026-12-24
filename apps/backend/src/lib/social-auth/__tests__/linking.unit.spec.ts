import {
  canLinkWithProof,
  canUnlink,
  decideSignIn,
  hashLinkCode,
  linkCodeMatches,
  newLinkCode,
} from "../linking"
import type { ExistingCustomer } from "../linking"
import { buildAuthMethodsPerActor, buildAuthModule, providerEnvStatus, socialProviderConfigs } from "../config"

const customer = (over: Partial<ExistingCustomer> = {}): ExistingCustomer => ({
  id: "cus_1",
  email: "shopper@example.com",
  unclaimedImport: false,
  hasVerifiedSocialIdentity: false,
  linkedProviders: [],
  ...over,
})

const decide = (matches: ExistingCustomer[], over: Record<string, unknown> = {}) =>
  decideSignIn({ provider: "google", email: "shopper@example.com", emailVerified: true, matches, ...over })

describe("decideSignIn", () => {
  it("creates a customer when nobody has the email", () => {
    expect(decide([])).toEqual({ action: "create" })
  })

  it("never signs in without a verified email", () => {
    expect(decide([], { emailVerified: false })).toEqual({ action: "reject", reason: "no_verified_email" })
    expect(decide([customer()], { email: null })).toEqual({ action: "reject", reason: "no_verified_email" })
  })

  it("pre-account-takeover: an existing password account is NOT linked by email, proof is required", () => {
    // attacker registered emailpass for the victim's address first; the victim now signs in with Google
    expect(decide([customer()])).toEqual({ action: "require_proof", customerId: "cus_1" })
    expect(decide([customer()], { provider: "apple" })).toEqual({ action: "require_proof", customerId: "cus_1" })
  })

  it("links an imported customer who never set a password (one-click claim)", () => {
    expect(decide([customer({ unclaimedImport: true })])).toEqual({
      action: "link",
      customerId: "cus_1",
      reason: "unclaimed_import",
    })
  })

  it("links a customer that already signed in with a verified social identity for the same email", () => {
    expect(decide([customer({ hasVerifiedSocialIdentity: true, linkedProviders: ["google"] })], { provider: "apple" })).toEqual({
      action: "link",
      customerId: "cus_1",
      reason: "verified_social",
    })
  })

  it("asks for proof when the same provider is already linked to that customer (a second Google identity)", () => {
    expect(
      decide([customer({ hasVerifiedSocialIdentity: true, unclaimedImport: true, linkedProviders: ["google"] })])
    ).toEqual({ action: "require_proof", customerId: "cus_1" })
  })

  it("refuses to guess between customers whose emails differ only by case", () => {
    expect(decide([customer(), customer({ id: "cus_2", email: "Shopper@example.com" })])).toEqual({ action: "conflict" })
  })
})

describe("canLinkWithProof", () => {
  const base = { provider: "google" as const, identityEmail: "Shopper@Example.com", customerEmail: "shopper@example.com", customerLinkedProviders: [] }

  it("links when the verified email matches the signed-in account", () => {
    expect(canLinkWithProof(base)).toEqual({ ok: true })
  })

  it("refuses a different email (login CSRF: someone else's identity pushed into a victim's session)", () => {
    expect(canLinkWithProof({ ...base, identityEmail: "attacker@example.com" })).toEqual({ ok: false, reason: "email_mismatch" })
    expect(canLinkWithProof({ ...base, identityEmail: null })).toEqual({ ok: false, reason: "email_mismatch" })
  })

  it("refuses a private relay address for an existing account (it never equals the real mailbox)", () => {
    expect(canLinkWithProof({ ...base, provider: "apple", identityEmail: "x1y2@privaterelay.appleid.com" })).toEqual({
      ok: false,
      reason: "email_mismatch",
    })
  })

  it("refuses a second identity of the same provider", () => {
    expect(canLinkWithProof({ ...base, customerLinkedProviders: ["google"] })).toEqual({ ok: false, reason: "provider_already_linked" })
  })
})

describe("canUnlink", () => {
  it("allows unlinking while a usable password remains", () => {
    expect(canUnlink({ hasUsablePassword: true, linkedProviders: ["google"] }, "google")).toBe(true)
  })
  it("allows unlinking one of two providers", () => {
    expect(canUnlink({ hasUsablePassword: false, linkedProviders: ["google", "apple"] }, "apple")).toBe(true)
  })
  it("refuses to unlink the last way to sign in", () => {
    expect(canUnlink({ hasUsablePassword: false, linkedProviders: ["google"] }, "google")).toBe(false)
  })
  it("refuses a provider that is not linked", () => {
    expect(canUnlink({ hasUsablePassword: true, linkedProviders: ["google"] }, "apple")).toBe(false)
  })
})

describe("link code", () => {
  it("matches only the issued code, once unexpired", () => {
    const { code, pending } = newLinkCode(1_000)
    expect(pending.hash).toBe(hashLinkCode(code))
    expect(pending.hash).not.toContain(code)
    expect(linkCodeMatches(pending, code, 2_000)).toBe(true)
    expect(linkCodeMatches(pending, code + "x", 2_000)).toBe(false)
    expect(linkCodeMatches(pending, "", 2_000)).toBe(false)
    expect(linkCodeMatches(pending, code, pending.expires_at + 1)).toBe(false)
    expect(linkCodeMatches(undefined, code, 2_000)).toBe(false)
    expect(linkCodeMatches({ hash: 5 }, code, 2_000)).toBe(false)
  })
})

describe("social provider registration (dormant unless fully configured)", () => {
  const google = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", GOOGLE_CALLBACK_URL: "https://shop.example/us/account/auth/google/callback" }
  const apple = {
    APPLE_CLIENT_ID: "com.rapidfire.web",
    APPLE_TEAM_ID: "T",
    APPLE_KEY_ID: "K",
    APPLE_PRIVATE_KEY: "pem",
    APPLE_CALLBACK_URL: "https://shop.example/us/account/auth/apple/callback",
  }

  it("is off with no env: no auth module override, no per-actor restriction", () => {
    expect(buildAuthModule({})).toBeNull()
    expect(buildAuthMethodsPerActor({})).toBeUndefined()
    expect(socialProviderConfigs({})).toEqual([])
  })

  it("stays off when only part of a provider's env is set", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined)
    expect(providerEnvStatus("google", { GOOGLE_CLIENT_ID: "id" })).toMatchObject({ enabled: false, partial: true })
    expect(buildAuthModule({ GOOGLE_CLIENT_ID: "id", ...{ APPLE_CLIENT_ID: "x" } })).toBeNull()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it("registers Google with the official provider, always alongside emailpass", () => {
    const module = buildAuthModule(google)!
    expect(module.resolve).toBe("@medusajs/medusa/auth")
    expect(module.options.providers.map((p) => p.id)).toEqual(["emailpass", "google"])
    expect(module.options.providers[1].resolve).toBe("@medusajs/medusa/auth-google")
    expect(module.options.providers[1].options).toEqual({
      clientId: "id",
      clientSecret: "secret",
      callbackUrl: google.GOOGLE_CALLBACK_URL,
    })
  })

  it("registers Apple from its own module, and both together", () => {
    const module = buildAuthModule({ ...google, ...apple })!
    expect(module.options.providers.map((p) => p.id)).toEqual(["emailpass", "google", "apple"])
    expect(module.options.providers[2].resolve).toBe("./src/modules/auth-apple")
  })

  it("keeps staff on emailpass and gives customers only the enabled providers", () => {
    expect(buildAuthMethodsPerActor(google)).toEqual({ user: ["emailpass"], customer: ["emailpass", "google"] })
    expect(buildAuthMethodsPerActor({ ...google, ...apple })).toEqual({ user: ["emailpass"], customer: ["emailpass", "google", "apple"] })
  })
})
