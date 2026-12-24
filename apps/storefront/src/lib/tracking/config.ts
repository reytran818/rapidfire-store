import "server-only"

import type { TrackingConfig } from "./types"

// Reads the tracking switches from the environment, on the server. Nothing is
// loaded in the browser unless this says so: with no variable set, `enabled`
// is false and every pixel id is null.
//
//   TRACKING_ENABLED         "true": first-party visitor id and event capture (also set on the backend)
//   FINGERPRINT_ENABLED      "true": FingerprintJS device id (needs TRACKING_ENABLED)
//   CONSENT_MODE             opt-out (default when unset or invalid) | notice | off (old-site behaviour)
//   NEXT_PUBLIC_GA4_ID, NEXT_PUBLIC_META_PIXEL_ID, NEXT_PUBLIC_TIKTOK_PIXEL_ID, NEXT_PUBLIC_CLARITY_ID
//
// Ids are checked against the shape of a real id before they are used, because
// they end up in script URLs; a value of any other shape is ignored.

const flag = (value: string | undefined) => (value ?? "").trim().toLowerCase() === "true"

const id = (value: string | undefined, pattern: RegExp, name: string): string | null => {
  const v = (value ?? "").trim()
  if (!v) return null
  if (pattern.test(v)) return v
  console.warn(`[tracking] ${name} ignored: not a valid id`)
  return null
}

export function parseConsentMode(value: string | undefined): TrackingConfig["consentMode"] {
  const v = (value ?? "").trim().toLowerCase()
  return v === "off" || v === "notice" ? v : "opt-out"
}

/**
 * The footer shows the "Do Not Sell or Share" control only when tracking is on and the mode is opt-out.
 * With tracking off nothing is collected, so there is nothing to opt out of and no control is shown.
 */
export function showsPrivacyChoice(config: TrackingConfig): boolean {
  return config.enabled && config.consentMode === "opt-out"
}

export function getTrackingConfig(env: Record<string, string | undefined> = process.env): TrackingConfig {
  const enabled = flag(env.TRACKING_ENABLED ?? env.NEXT_PUBLIC_TRACKING_ENABLED)
  return {
    enabled,
    fingerprint: enabled && flag(env.FINGERPRINT_ENABLED ?? env.NEXT_PUBLIC_FINGERPRINT_ENABLED),
    consentMode: parseConsentMode(env.CONSENT_MODE ?? env.NEXT_PUBLIC_CONSENT_MODE),
    ga4: id(env.NEXT_PUBLIC_GA4_ID, /^G-[A-Z0-9]{4,16}$/, "NEXT_PUBLIC_GA4_ID"),
    meta: id(env.NEXT_PUBLIC_META_PIXEL_ID, /^\d{5,20}$/, "NEXT_PUBLIC_META_PIXEL_ID"),
    tiktok: id(env.NEXT_PUBLIC_TIKTOK_PIXEL_ID, /^[A-Z0-9]{8,32}$/, "NEXT_PUBLIC_TIKTOK_PIXEL_ID"),
    clarity: id(env.NEXT_PUBLIC_CLARITY_ID, /^[a-z0-9]{6,16}$/, "NEXT_PUBLIC_CLARITY_ID"),
  }
}

