import type { ConsentMode } from "./types"
import { readCookie, writeCookie } from "./storage"

// CONSENT_MODE decides what may run:
//   off      old-site behaviour: everything configured runs.
//   notice   the same, plus a notice at collection (the banner is a separate component).
//   opt-out  Global Privacy Control, or the "Do Not Sell or Share" choice, switches off the ad pixels
//            (GA4, Meta, TikTok) and the device fingerprint. First-party counting and Clarity (masked)
//            keep running: they sell and share nothing. Counsel decides whether that is right.

export const DNSS_COOKIE = "rf_dnss"
export const NOTICE_COOKIE = "rf_notice"
export const CONSENT_EVENT = "rf-consent"

export type Consent = {
  /** GA4, Meta Pixel, TikTok Pixel may load. */
  adPixels: boolean
  /** FingerprintJS may run. */
  fingerprint: boolean
  optedOut: boolean
  reason: "gpc" | "choice" | null
}

export type Signals = { gpc: boolean; dnss: boolean }

export function readSignals(): Signals {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean }
  return { gpc: nav.globalPrivacyControl === true, dnss: readCookie(DNSS_COOKIE) === "1" }
}

export function evaluateConsent(mode: ConsentMode, signals: Signals): Consent {
  if (mode !== "opt-out") {
    return { adPixels: true, fingerprint: true, optedOut: false, reason: null }
  }
  const optedOut = signals.gpc || signals.dnss
  return {
    adPixels: !optedOut,
    fingerprint: !optedOut,
    optedOut,
    reason: signals.gpc ? "gpc" : signals.dnss ? "choice" : null,
  }
}

/** The shopper's own "Do Not Sell or Share" choice (a first-party cookie for one year). */
export function setOptOutChoice(on: boolean) {
  if (on) writeCookie(DNSS_COOKIE, "1", 60 * 60 * 24 * 365)
  else writeCookie(DNSS_COOKIE, "", 0)
  window.dispatchEvent(new Event(CONSENT_EVENT))
}
