import type { PrivacyFacts } from "@lib/content/legal"
import type { TrackingConfig } from "./types"
import { runningPixels } from "./running-pixels"

/** What the running site has switched on, for the privacy page's "currently runs" facts (generated, counsel reviews). */
export function privacyFacts(t: TrackingConfig): PrivacyFacts {
  const pixels = runningPixels(t)
  return {
    consentMode: t.consentMode,
    firstPartyCounting: t.enabled,
    fingerprint: t.fingerprint,
    ga4: !!pixels.ga4,
    meta: !!pixels.meta,
    tiktok: !!pixels.tiktok,
    clarity: !!pixels.clarity,
  }
}
