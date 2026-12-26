"use client"

import { ADDRESS_PARAM, useUrlOverlay } from "@lib/hooks/use-url-overlay"
import { deliveryPanel, overlayShell } from "@lib/performance/overlay-loaders"
import dynamic from "next/dynamic"
import { clsx as clx } from "clsx"
import { PinIcon } from "@modules/design/components/icons"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { useEffect, useId, useState, useSyncExternalStore } from "react"

const Panel = dynamic(deliveryPanel.draw as typeof deliveryPanel.load, { ssr: false })
const warm = () => {
  deliveryPanel.warm()
  overlayShell.warm()
}

export const DELIVERY_COOKIE = "rf_delivery"
const ONE_YEAR = 60 * 60 * 24 * 365
const MAX_LENGTH = 120

// One saved label shared by every pill on the page (the phone bar and the desktop strip both render one), read from
// the cookie after hydration: the header HTML is shared by every shopper.
const listeners = new Set<() => void>()
let cached: string | null = null
function readCookie() {
  if (cached !== null) return cached
  const match = document.cookie.match(new RegExp(`(?:^|; )${DELIVERY_COOKIE}=([^;]*)`))
  try {
    cached = match ? decodeURIComponent(match[1]).slice(0, MAX_LENGTH) : ""
  } catch {
    cached = ""
  }
  return cached
}
const subscribeSaved = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function writeSaved(clean: string) {
  const secure = window.location.protocol === "https:" ? "; Secure" : ""
  document.cookie = clean
    ? `${DELIVERY_COOKIE}=${encodeURIComponent(clean)}; Max-Age=${ONE_YEAR}; Path=/; SameSite=Lax${secure}`
    : `${DELIVERY_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax${secure}`
  cached = clean
  listeners.forEach((listener) => listener())
}

/**
 * Delivery address control: pin + text in the header (spec 3.1) that opens a
 * wide sheet with one input row (spec 3.2). The value is only stored in a
 * cookie for now: it is a label, not a delivery coverage check (owner question 58, decided A). The sheet is URL-driven
 * (?address=1), so Back and Escape close it, and the input takes focus. On phones the chip sits in the top bar
 * (`panel={false}`: the desktop strip's pill owns the one sheet), so only one dialog exists per page.
 */
export default function DeliveryPill({
  initial = "",
  className,
  panel = true,
}: {
  /** The header HTML is shared by every shopper, so the saved address is read from the cookie after hydration. */
  initial?: string
  className?: string
  /** False for a second opener on the same page: the sheet is rendered once, by the pill that keeps `panel`. */
  panel?: boolean
}) {
  const overlay = useUrlOverlay()
  const open = useSearchParams().get(ADDRESS_PARAM) === "1"
  const [mounted, setMounted] = useState(false)
  useEffect(() => { if (open) setMounted(true) }, [open])
  const saved = useSyncExternalStore(subscribeSaved, readCookie, () => initial)
  const [draft, setDraft] = useState(initial)
  const inputId = useId()
  // The sheet opens with the saved label, whichever pill opened it.
  useEffect(() => {
    if (open) setDraft(saved)
  }, [open, saved])

  const close = () => overlay.close(ADDRESS_PARAM)

  const save = (value: string) => {
    writeSaved(value.trim().slice(0, MAX_LENGTH))
    close()
  }

  return (
    <>
      <button
        type="button"
        onPointerEnter={warm}
        onPointerDown={warm}
        onFocus={warm}
        onClick={() => {
          setDraft(saved)
          overlay.open(ADDRESS_PARAM, "1")
        }}
        aria-haspopup="dialog"
        aria-label={saved ? `${saved}: delivery address label. Change it` : "Set delivery address label"}
        data-testid="delivery-pill"
        className={clx(
          "rf-shell-label flex min-h-11 min-w-0 max-w-full items-center gap-2.5 rounded-btn px-4 text-left text-micro font-medium text-fg hover:bg-panel-raised medium:max-w-[363px] medium:px-2.5",
          className
        )}
      >
        <PinIcon size={24} className="shrink-0" />
        <span className="truncate">{saved || "Delivery address"}</span>
      </button>

      {panel && (open || mounted) && <Panel open={open} close={close} saved={saved} draft={draft} setDraft={setDraft} inputId={inputId} save={save} maxLength={MAX_LENGTH} />}
    </>
  )
}
