"use client"

import { ActionButton } from "@modules/design"
import Image from "next/image"
import { usePathname } from "next/navigation"
import { isAgeExemptPath } from "@lib/age-exempt"
import { confirmAge } from "@lib/util/age-gate-boot"
import { restoreSavedTheme } from "@lib/util/theme"
import HeroPicture from "@modules/home/components/hero-picture"
import { useEffect, useRef, useState } from "react"

const LEAVE_URL = "https://www.google.com"

const hasConfirmedAge = () =>
  document.cookie.split("; ").includes("rf_age_ok=1")

/**
 * 21+ entry gate. UX only: the date-of-birth attestation is validated again
 * server-side before an order can be completed.
 *
 * The dialog is part of the server HTML so content is never shown unblocked.
 * An inline script in <head> (see app/layout.tsx) marks
 * `html[data-age-gate="ok"]` before first paint when the cookie exists, and
 * CSS hides the dialog in that case, so returning visitors see no flash.
 */
export default function AgeGate() {
  const [open, setOpen] = useState(true)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const leaveRef = useRef<HTMLAnchorElement>(null)

  const pathname = usePathname()

  // Re-checked on EVERY navigation, not only on load: a visitor who reached an exempt page (unsubscribe, confirm-email:
  // bare layout, no catalog, data-age-gate="exempt", which is NOT "ok") and then clicks through to the store gets the
  // gate. Nothing is stored as an age confirmation for an exempt page.
  useEffect(() => {
    const root = document.documentElement
    // The error shell can also drop data-theme; restore a saved Dark (see restoreSavedTheme).
    restoreSavedTheme()
    if (hasConfirmedAge()) {
      root.dataset.ageGate = "ok"
      setOpen(false)
    } else if (isAgeExemptPath(pathname)) {
      root.dataset.ageGate = "exempt"
      setOpen(false)
    } else {
      root.dataset.ageGate = "pending"
      setOpen(true)
    }
  }, [pathname])

  // While the gate is up, make everything behind it inert and focus the primary action. A visitor who has already passed
  // it may be typing in the page when the app starts: `open` is still true then, and inert would take the field away.
  useEffect(() => {
    const content = document.getElementById("rf-content")
    if (!content) return
    if (open && document.documentElement.dataset.ageGate === "pending") {
      content.setAttribute("inert", "")
      confirmRef.current?.focus()
    } else {
      content.removeAttribute("inert")
    }
    return () => content.removeAttribute("inert")
  }, [open])

  // Minimal focus trap between the two controls; Escape intentionally does nothing.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== "Tab") return
    const first = confirmRef.current
    const last = leaveRef.current
    if (!first || !last) return
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  if (!open) return null

  return (
    <div
      id="age-gate"
      role="dialog"
      aria-modal="true"
      aria-labelledby="age-gate-title"
      aria-describedby="age-gate-desc"
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-[1000] flex items-start justify-center overflow-y-auto bg-overlay p-4"
      data-testid="age-gate"
    >
      {/* Backdrop: the original home hero picture (owner, 2026-11-13), with the same image settings as the hero so the browser
          fetches it once. Decorative; a dark tint keeps the panel readable. */}
      <div aria-hidden="true" className="fixed inset-0 bg-band" data-testid="age-gate-backdrop">
        <HeroPicture />
        <div className="rf-gate-tint absolute inset-0" />
      </div>
      <div className="relative my-auto w-full max-w-[32rem] rounded-modal border border-hairline-strong bg-band p-6 text-white xsmall:p-10">
        <div className="flex flex-col items-center text-center">
          <span className="flex size-20 items-center justify-center rounded-full bg-white">
            <Image
              src="/brand/android-icon-192x192.png"
              alt="Rapid Fire"
              width={80}
              height={80}
              className="size-20 rounded-full"
            />
          </span>
          <h2
            id="age-gate-title"
            className="mt-6 font-display text-modal-title font-medium"
          >
            Are you 21 or older?
          </h2>
          <p
            id="age-gate-desc"
            className="mt-3 text-prose text-white"
          >
            Rapid Fire sells cannabis products to adults only. By entering you
            confirm that you are at least 21 years old.
          </p>

          <div className="mt-6 flex w-full flex-col gap-3">
            <ActionButton
              id="age-gate-confirm"
              ref={confirmRef}
              size="lg"
              className="uppercase tracking-wider"
              fullWidth
              onClick={() => {
                confirmAge()
                setOpen(false)
              }}
              data-testid="age-gate-confirm"
            >
              I am 21 or older
            </ActionButton>
            <a
              ref={leaveRef}
              href={LEAVE_URL}
              rel="noopener noreferrer"
              data-testid="age-gate-leave"
              className="inline-flex min-h-btn-lg w-full items-center justify-center rounded-btn border border-hairline-strong bg-band font-display text-base font-bold uppercase tracking-wider text-white hover:bg-panel hover:text-fg"
            >
              Leave
            </a>
          </div>

          <p className="mt-5 text-note text-white">
            Your date of birth is attested again at checkout. We never sell to
            anyone under 21.
          </p>
        </div>
      </div>
    </div>
  )
}
