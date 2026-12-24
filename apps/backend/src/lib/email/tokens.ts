import { createHmac, timingSafeEqual } from "node:crypto"
import { MedusaError } from "@medusajs/framework/utils"
import type { EmailEnv } from "./config"

// Signed, stateless tokens for links in lifecycle email:
//   unsub    one-click unsubscribe   subject = email_preference id, no expiry (must keep working)
//   confirm  double opt-in           subject = email_preference id, bound to the request time, 7 days
//   cart     restore an abandoned cart  subject = cart id, 7 days
//
// A token is `v1.<base64url payload>.<base64url HMAC-SHA256>`. The payload carries an id and a
// purpose, never an email address, a name or any other personal data, and a token made for one
// purpose is refused for every other (the purpose is signed and checked). The key is
// EMAIL_TOKEN_SECRET, or JWT_SECRET with a fixed prefix so the two never collide.

export type TokenPurpose = "unsub" | "confirm" | "cart" | "stock"

export type TokenPayload = {
  /** purpose */
  p: TokenPurpose
  /** subject id (email_preference id or cart id) */
  i: string
  /** expiry, seconds since the epoch (omitted = never expires) */
  x?: number
  /** issued-at / request stamp, seconds since the epoch (binds a confirm link to one request) */
  t?: number
}

export const CONFIRM_TTL_SECONDS = 7 * 24 * 3600
export const CART_LINK_TTL_SECONDS = 7 * 24 * 3600
const MAX_TOKEN_LENGTH = 600
const VERSION = "v1"

export function resolveTokenSecret(env: EmailEnv = process.env): string {
  const secret = (env.EMAIL_TOKEN_SECRET ?? "").trim() || (env.JWT_SECRET ?? "").trim()
  if (!secret) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "EMAIL_TOKEN_SECRET (or JWT_SECRET) is required to sign email links"
    )
  }
  return secret
}

function b64url(buffer: Buffer): string {
  return buffer.toString("base64url")
}

function mac(secret: string, body: string): Buffer {
  return createHmac("sha256", `rapidfire-email-token:${secret}`).update(`${VERSION}.${body}`).digest()
}

export function signToken(payload: TokenPayload, secret: string): string {
  const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"))
  return `${VERSION}.${body}.${b64url(mac(secret, body))}`
}

export type VerifyResult =
  | { ok: true; payload: TokenPayload }
  | { ok: false; reason: "malformed" | "bad_signature" | "wrong_purpose" | "expired" }

/** Verifies signature, purpose and expiry. Never throws. */
export function verifyToken(
  token: unknown,
  purpose: TokenPurpose,
  secret: string,
  nowMs: number = Date.now()
): VerifyResult {
  if (typeof token !== "string" || token.length < 20 || token.length > MAX_TOKEN_LENGTH) {
    return { ok: false, reason: "malformed" }
  }
  const parts = token.split(".")
  if (parts.length !== 3 || parts[0] !== VERSION) {
    return { ok: false, reason: "malformed" }
  }
  const [, body, signature] = parts
  let given: Buffer
  try {
    given = Buffer.from(signature, "base64url")
  } catch {
    return { ok: false, reason: "malformed" }
  }
  const expected = mac(secret, body)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: "bad_signature" }
  }
  let payload: TokenPayload
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as TokenPayload
  } catch {
    return { ok: false, reason: "malformed" }
  }
  if (!payload || typeof payload.i !== "string" || !payload.i || typeof payload.p !== "string") {
    return { ok: false, reason: "malformed" }
  }
  if (payload.p !== purpose) {
    return { ok: false, reason: "wrong_purpose" }
  }
  if (payload.x !== undefined && (typeof payload.x !== "number" || payload.x * 1000 < nowMs)) {
    return { ok: false, reason: "expired" }
  }
  return { ok: true, payload }
}

export function unsubscribeToken(preferenceId: string, secret: string): string {
  return signToken({ p: "unsub", i: preferenceId }, secret)
}

export function confirmToken(preferenceId: string, requestedAtMs: number, secret: string, nowMs = Date.now()): string {
  return signToken(
    {
      p: "confirm",
      i: preferenceId,
      t: Math.floor(requestedAtMs / 1000),
      x: Math.floor(nowMs / 1000) + CONFIRM_TTL_SECONDS,
    },
    secret
  )
}

/**
 * Confirms a back-in-stock request made by a guest (subject = stock_alert id, bound to its request stamp, 7 days).
 * A link from an older request for the same address and variant never confirms a newer one.
 */
export function stockConfirmToken(alertId: string, requestedAtMs: number, secret: string, nowMs = Date.now()): string {
  return signToken(
    {
      p: "stock",
      i: alertId,
      t: Math.floor(requestedAtMs / 1000),
      x: Math.floor(nowMs / 1000) + CONFIRM_TTL_SECONDS,
    },
    secret
  )
}

export function cartToken(cartId: string, secret: string, nowMs = Date.now()): string {
  return signToken(
    { p: "cart", i: cartId, t: Math.floor(nowMs / 1000), x: Math.floor(nowMs / 1000) + CART_LINK_TTL_SECONDS },
    secret
  )
}
