import { createHmac } from "node:crypto"

// Visitor tracking settings, read from env. Pure: callers pass `process.env`.

export const BUSINESS_TZ = "America/Los_Angeles"
// 13 months (owner decision 2026-12-03): a year-over-year comparison of the same month stays possible.
export const DEFAULT_RETENTION_DAYS = 395
export const MIN_RETENTION_DAYS = 7
export const MAX_RETENTION_DAYS = 730

export type TrackingEnv = Record<string, string | undefined>

/** TRACKING_ENABLED=true turns the ingestion route on. Anything else (or unset) = off, nothing is stored. */
export function isTrackingEnabled(env: TrackingEnv = process.env): boolean {
  return (env.TRACKING_ENABLED ?? "").trim().toLowerCase() === "true"
}

/** Days the event rows (with their raw IP) are kept (VISITOR_EVENT_RETENTION_DAYS, default 395 = 13 months, clamped to 7..730). */
export function retentionDays(env: TrackingEnv = process.env): number {
  const raw = Number.parseInt((env.VISITOR_EVENT_RETENTION_DAYS ?? "").trim(), 10)
  if (!Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_RETENTION_DAYS
  }
  return Math.min(MAX_RETENTION_DAYS, Math.max(MIN_RETENTION_DAYS, raw))
}

/**
 * The HMAC key for IP and user-agent hashes. VISITOR_HASH_SECRET is required in
 * production. Elsewhere it falls back to a key derived from JWT_SECRET so local
 * development works without extra setup. Returns null when no key can be had
 * (production without the variable): ingestion then refuses to store anything,
 * it never falls back to hashing without a key.
 */
export function visitorHashSecret(env: TrackingEnv = process.env): string | null {
  const explicit = env.VISITOR_HASH_SECRET?.trim()
  if (explicit && explicit.length >= 16) {
    return explicit
  }
  if (env.NODE_ENV === "production") {
    return null
  }
  const jwt = env.JWT_SECRET?.trim()
  return jwt ? createHmac("sha256", jwt).update("rf-visitor-hash-dev").digest("hex") : null
}

/** IPINFO_TOKEN (backend env only). Null when unset: no lookup runs and addresses stay queued. */
export function ipinfoToken(env: TrackingEnv = process.env): string | null {
  const token = env.IPINFO_TOKEN?.trim()
  return token ? token : null
}
