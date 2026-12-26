"use client"

import Overlay from "@modules/common/components/overlay"
import OverlayBar from "@modules/common/components/overlay/bar"
import FirstField from "@modules/common/components/overlay/first-field"
import ActionButton from "@modules/design/components/action-button"
import { PinIcon } from "@modules/design/components/icons"
import { CONSENT_EVENT, readSignals } from "@lib/tracking/consent"
import { isTrackingOn, track } from "@lib/tracking/track"
import { useEffect, useState } from "react"

// Wording for counsel review (docs/owner-decisions.md): precise location is sensitive personal information.
const LOCATION_NOTE =
  "Optional. Shares your device's precise location with Rapid Fire for store analytics, only when you tap. Precise location is sensitive personal information under California law."
const LOCATION_RESULT: Record<string, string> = {
  saved: "Location shared.",
  denied: "Location not shared. Your browser did not allow it.",
  unavailable: "This browser cannot share a location.",
  failed: "Location not shared. Please try again.",
  opted_out: "Location not shared. Your privacy choice is on.",
}

/** No Global Privacy Control and no "Do Not Sell or Share" choice (precise location honours both in every mode). */
const noPrivacyChoice = () => {
  const { gpc, dnss } = readSignals()
  return !gpc && !dnss
}

/**
 * "Use my location": only while tracking runs and no privacy choice is on; the browser is asked only after the
 * tap. The choice is checked again on the tap, after the browser answers, and by the /api/vt/location proxy.
 */
function ShareLocation() {
  const [shown, setShown] = useState(false)
  const [state, setState] = useState<string | null>(null)
  useEffect(() => {
    const update = () => setShown(isTrackingOn() && noPrivacyChoice())
    update()
    window.addEventListener(CONSENT_EVENT, update)
    return () => window.removeEventListener(CONSENT_EVENT, update)
  }, [])
  if (!shown) return null
  return (
    <div className="px-modal-pad pt-4">
      <button
        type="button"
        className="min-h-11 text-body font-semibold text-fg underline underline-offset-4 disabled:opacity-60"
        disabled={state === "busy"}
        data-testid="share-location"
        onClick={() => {
          setState("busy")
          void import("@lib/tracking/device-location")
            .then((m) => m.shareDeviceLocation())
            .catch(() => "failed")
            .then(setState)
        }}
      >
        Use my location
      </button>
      <p className="text-note text-fg-muted">{LOCATION_NOTE}</p>
      <p className="text-note text-fg" role="status" aria-live="polite">
        {state && state !== "busy" ? LOCATION_RESULT[state] : ""}
      </p>
    </div>
  )
}

type DeliveryPanelProps = {
  open: boolean
  close: () => void
  saved: string
  draft: string
  setDraft: (value: string) => void
  inputId: string
  maxLength: number
  save: (value: string) => void
}

export default function DeliveryPanel({ open, close, saved, draft, setDraft, inputId, save, maxLength }: DeliveryPanelProps) {
  return (
      <Overlay open={open} onClose={close} size="sm" title="Address label" typing>
        <form
          className="flex flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault()
            track({ type: "address_set", action: draft.trim() ? "saved" : "cleared" })
            save(draft)
          }}
        >
          <div className="px-modal-pad pb-5">
            <label htmlFor={inputId} className="text-body text-fg-muted">
              Save a ZIP code or street address as a label on this device. It is
              only a label: it does not check whether we deliver there.
            </label>
          </div>
          <div className="relative border-y border-hairline-strong">
            <PinIcon
              size={24}
              className="pointer-events-none absolute left-[22px] top-1/2 -translate-y-1/2 text-fg"
            />
            <FirstField
              id={inputId}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={maxLength}
              autoComplete="postal-code"
              placeholder="ZIP code or address"
              enterKeyHint="done"
              className="min-h-[5.0625rem] w-full bg-transparent py-[30px] pl-[63px] pr-[30px] text-base text-fg placeholder:text-fg-muted focus:outline-none"
              data-testid="delivery-input"
            />
          </div>
          <ShareLocation />
          <OverlayBar className="mt-auto flex gap-4 p-modal-pad">
            {saved && (
              <ActionButton
                variant="outline"
                size="lg"
                onClick={() => {
                  track({ type: "address_set", action: "cleared" })
                  save("")
                }}
              >
                Clear
              </ActionButton>
            )}
            <ActionButton type="submit" size="lg" fullWidth>
              Save
            </ActionButton>
          </OverlayBar>
        </form>
      </Overlay>
  )
}
