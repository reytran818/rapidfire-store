"use client"

import { CONSENT_EVENT, DNSS_COOKIE, readSignals, setOptOutChoice } from "@lib/tracking/consent"
import { clearFingerprint, readCookie } from "@lib/tracking/storage"
import type { ConsentMode } from "@lib/tracking/types"
import { useSyncExternalStore } from "react"

const subscribe = (notify: () => void) => {
  window.addEventListener(CONSENT_EVENT, notify)
  return () => window.removeEventListener(CONSENT_EVENT, notify)
}
// 0 = not opted out, 1 = opted out by choice, 2 = Global Privacy Control
const snapshot = () => (readSignals().gpc ? 2 : readCookie(DNSS_COOKIE) === "1" ? 1 : 0)

/**
 * "Do Not Sell or Share My Personal Information" (footer). The footer renders it only
 * when showsPrivacyChoice is true (TRACKING_ENABLED=true and CONSENT_MODE opt-out); this
 * component also renders nothing for any other mode. Choosing it (or a browser
 * sending Global Privacy Control) stops the ad pixels and the device
 * fingerprint; the page reloads so nothing already loaded keeps running.
 */
export default function PrivacyChoices({ mode }: { mode: ConsentMode }) {
  const state = useSyncExternalStore(subscribe, snapshot, () => 0)
  if (mode !== "opt-out") return null

  const optedOut = state !== 0
  const toggle = () => {
    const next = state !== 1
    setOptOutChoice(next)
    if (next) clearFingerprint()
    window.location.reload()
  }

  return (
    <div className="flex flex-col gap-1" data-testid="privacy-choices">
      {state === 2 ? (
        <p className="text-note text-white/70" role="status">
          Your browser sends Global Privacy Control, so we treat this as a request not to sell or share your personal information.
        </p>
      ) : (
        <button
          type="button"
          onClick={toggle}
          aria-pressed={optedOut}
          className="self-start text-left text-note text-white underline underline-offset-4"
          data-testid="dnss-toggle"
        >
          Do Not Sell or Share My Personal Information
        </button>
      )}
      {state === 1 && (
        <p className="text-note text-white/70" role="status">
          Your choice is saved. Advertising pixels and device fingerprinting are off. Select the link again to turn them back on.
        </p>
      )}
    </div>
  )
}
