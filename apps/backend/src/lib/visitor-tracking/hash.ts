import { createHmac } from "node:crypto"

/**
 * Keyed, truncated hash of a signal (IP address, user agent). HMAC-SHA256 with
 * VISITOR_HASH_SECRET, 32 hex characters. The raw value is never stored, and
 * without the key the hash cannot be recomputed from a guessed address.
 * The label keeps the two signals from colliding.
 */
export function hashSignal(secret: string, label: string, value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!secret || !trimmed) {
    return null
  }
  return createHmac("sha256", secret).update(`${label}:${trimmed}`).digest("hex").slice(0, 32)
}

export const hashIp = (secret: string, ip: string | null | undefined) => hashSignal(secret, "ip", ip)
export const hashUserAgent = (secret: string, ua: string | null | undefined) => hashSignal(secret, "ua", ua)
