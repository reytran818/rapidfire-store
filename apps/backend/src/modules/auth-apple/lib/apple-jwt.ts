import { createPrivateKey, createPublicKey, createVerify, sign, timingSafeEqual } from "node:crypto"
import type { JsonWebKey, KeyObject } from "node:crypto"
import { MedusaError } from "@medusajs/framework/utils"

// Sign in with Apple token handling, with no dependencies (node:crypto only):
//   - the client secret is a short-lived ES256 JWT signed with the .p8 key
//   - the id_token is an RS256 JWT verified against Apple's published JWKS
// Kept free of Medusa imports so the unit tests exercise it with a locally generated key.

export const APPLE_ISSUER = "https://appleid.apple.com"
export const APPLE_JWKS_URL = "https://appleid.apple.com/auth/keys"
export const APPLE_AUTHORIZE_URL = "https://appleid.apple.com/auth/authorize"
export const APPLE_TOKEN_URL = "https://appleid.apple.com/auth/token"

/** Clock skew tolerated on exp / iat, in seconds. */
export const CLOCK_SKEW_SECONDS = 60

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url")
}

/** The .p8 key from an env var: real newlines or the two-character sequence \n, optional quotes. */
export function normalizePrivateKey(raw: string): string {
  let value = raw.trim()
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1)
  }
  return value.replace(/\\n/g, "\n").trim()
}

export function loadPrivateKey(raw: string): KeyObject {
  const key = createPrivateKey(normalizePrivateKey(raw))
  if (key.asymmetricKeyType !== "ec") {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "APPLE_PRIVATE_KEY must be an EC (P-256) key, the .p8 file from Apple")
  }
  return key
}

export type ClientSecretInput = {
  teamId: string
  keyId: string
  clientId: string
  privateKey: KeyObject
  /** Seconds since epoch. Defaults to now. */
  now?: number
  /** Lifetime in seconds. Apple allows up to 6 months; one is only needed per token exchange. */
  ttlSeconds?: number
}

export function createClientSecret(input: ClientSecretInput): string {
  const now = input.now ?? Math.floor(Date.now() / 1000)
  const header = { alg: "ES256", kid: input.keyId, typ: "JWT" }
  const payload = {
    iss: input.teamId,
    iat: now,
    exp: now + (input.ttlSeconds ?? 600),
    aud: APPLE_ISSUER,
    sub: input.clientId,
  }
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`
  // JWS wants the raw r||s signature, not DER.
  const signature = sign("sha256", Buffer.from(signingInput), {
    key: input.privateKey,
    dsaEncoding: "ieee-p1363",
  })
  return `${signingInput}.${b64url(signature)}`
}

export type AppleJwk = JsonWebKey & { kid?: string; alg?: string; use?: string }
/** `forceRefresh` asks for a fresh copy (an unknown kid after Apple rotated its keys). */
export type JwksFetcher = (options?: { forceRefresh?: boolean }) => Promise<{ keys: AppleJwk[] }>

export type AppleIdTokenClaims = {
  iss: string
  aud: string
  sub: string
  exp: number
  iat: number
  nonce?: string
  email?: string
  email_verified?: boolean | string
  is_private_email?: boolean | string
  real_user_status?: number
  [key: string]: unknown
}

export type VerifyIdTokenInput = {
  idToken: string
  clientId: string
  expectedNonce: string
  getJwks: JwksFetcher
  now?: number
}

export class AppleTokenError extends Error {}

function decodePart(part: string, what: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(Buffer.from(part, "base64url").toString("utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "not an object")
    }
    return parsed as Record<string, unknown>
  } catch {
    throw new AppleTokenError(`Apple id_token has an unreadable ${what}`)
  }
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Apple sends booleans as the strings "true" / "false" in some tokens. */
export function isTrue(value: unknown): boolean {
  return value === true || value === "true"
}

/**
 * Verifies an Apple id_token: RS256 signature against Apple's JWKS (matched by kid), iss, aud (our
 * Services ID), exp / iat with a small skew, nonce, and a present sub. Throws AppleTokenError.
 */
export async function verifyIdToken(input: VerifyIdTokenInput): Promise<AppleIdTokenClaims> {
  const parts = input.idToken.split(".")
  if (parts.length !== 3 || parts.some((p) => !p)) {
    throw new AppleTokenError("Apple id_token is malformed")
  }
  const header = decodePart(parts[0], "header")
  // Pin the algorithm: never accept "none" or an HMAC "signed" with the public key.
  if (header.alg !== "RS256") {
    throw new AppleTokenError("Apple id_token must be signed with RS256")
  }
  if (typeof header.kid !== "string" || !header.kid) {
    throw new AppleTokenError("Apple id_token has no key id")
  }

  const findKey = (keys: AppleJwk[]) => keys.find((k) => k.kid === header.kid && (!k.kty || k.kty === "RSA"))
  let jwk = findKey((await input.getJwks()).keys)
  if (!jwk) {
    // Apple may have rotated its keys since the cached copy: refetch once (the fetcher limits how often).
    jwk = findKey((await input.getJwks({ forceRefresh: true })).keys)
  }
  if (!jwk) {
    throw new AppleTokenError("Apple id_token was signed with an unknown key")
  }
  const publicKey = createPublicKey({ key: jwk, format: "jwk" })
  const verifier = createVerify("RSA-SHA256")
  verifier.update(`${parts[0]}.${parts[1]}`)
  let signatureOk = false
  try {
    signatureOk = verifier.verify(publicKey, Buffer.from(parts[2], "base64url"))
  } catch {
    signatureOk = false
  }
  if (!signatureOk) {
    throw new AppleTokenError("Apple id_token signature is invalid")
  }

  const claims = decodePart(parts[1], "payload") as AppleIdTokenClaims
  const now = input.now ?? Math.floor(Date.now() / 1000)

  if (claims.iss !== APPLE_ISSUER) {
    throw new AppleTokenError("Apple id_token has the wrong issuer")
  }
  // aud must be exactly our Services ID (a string); an array would let another client's token through.
  if (typeof claims.aud !== "string" || claims.aud !== input.clientId) {
    throw new AppleTokenError("Apple id_token was issued for a different client")
  }
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SECONDS < now) {
    throw new AppleTokenError("Apple id_token has expired")
  }
  if (typeof claims.iat === "number" && claims.iat - CLOCK_SKEW_SECONDS > now) {
    throw new AppleTokenError("Apple id_token was issued in the future")
  }
  if (!input.expectedNonce || typeof claims.nonce !== "string" || !safeEqual(claims.nonce, input.expectedNonce)) {
    throw new AppleTokenError("Apple id_token nonce does not match")
  }
  if (typeof claims.sub !== "string" || !claims.sub) {
    throw new AppleTokenError("Apple id_token has no subject")
  }
  return claims
}

/**
 * Apple's JWKS, cached in memory for an hour. An unknown kid asks for a refresh, honoured at most once
 * per `minRefreshMs` (default a minute), so a flood of forged tokens cannot turn into a flood of fetches.
 */
export function createCachedJwksFetcher(
  fetchImpl: typeof fetch = fetch,
  ttlMs = 60 * 60 * 1000,
  minRefreshMs = 60 * 1000,
  now: () => number = Date.now
): JwksFetcher {
  let cached: { keys: AppleJwk[]; at: number } | null = null
  const load = async () => {
    const response = await fetchImpl(APPLE_JWKS_URL, { headers: { accept: "application/json" } })
    if (!response.ok) {
      throw new AppleTokenError(`Could not fetch Apple's signing keys (${response.status})`)
    }
    const body = (await response.json()) as { keys?: AppleJwk[] }
    if (!Array.isArray(body.keys)) {
      throw new AppleTokenError("Apple's signing keys response was not understood")
    }
    cached = { keys: body.keys, at: now() }
    return { keys: body.keys }
  }
  return async (options) => {
    if (cached) {
      const age = now() - cached.at
      if (options?.forceRefresh ? age < minRefreshMs : age < ttlMs) {
        return { keys: cached.keys }
      }
    }
    return load()
  }
}

/**
 * Apple posts the user's name ONLY on the first consent, as a JSON string in the `user` form field:
 * {"name":{"firstName":"..","lastName":".."},"email":".."}. It is unsigned, so it is used for
 * display only (first and last name), cut to a sane length, and never for identity or email.
 */
export function parseAppleUserField(raw: unknown): { given_name?: string; family_name?: string } {
  if (typeof raw !== "string" || !raw || raw.length > 2000) {
    return {}
  }
  try {
    const parsed = JSON.parse(raw) as { name?: { firstName?: unknown; lastName?: unknown } }
    const clean = (value: unknown) =>
      typeof value === "string"
        ? value.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 60) || undefined
        : undefined
    return { given_name: clean(parsed.name?.firstName), family_name: clean(parsed.name?.lastName) }
  } catch {
    return {}
  }
}
