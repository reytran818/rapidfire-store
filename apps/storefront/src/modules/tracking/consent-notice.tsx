"use client"

import { NOTICE_COOKIE } from "@lib/tracking/consent"
import { readCookie, writeCookie } from "@lib/tracking/storage"
import { ActionButton } from "@modules/design"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { useEffect, useRef, useState } from "react"

// Notice at collection (CONSENT_MODE=notice). PLACEHOLDER WORDING: counsel must
// approve the text and the privacy policy it links to before launch. It is a
// notice, not a choice: tracking is not held back by it.
export const NOTICE_TEXT =
  "Rapid Fire uses cookies and similar technologies to understand how the store is used and to measure advertising. " +
  "That includes the pages you view, your device and approximate location. Some of it is shared with analytics and advertising partners."

export default function ConsentNotice() {
  const [visible, setVisible] = useState(false)
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    setVisible(readCookie(NOTICE_COOKIE) !== "1")
  }, [])

  // The notice floats over the page, so the page gets room beneath its last line (the footer links
  // must stay reachable) for as long as the notice is shown: the bars it sits above, itself and a gap.
  useEffect(() => {
    const el = ref.current
    if (!visible || !el) return
    const body = document.body
    const before = body.style.paddingBottom
    const fit = () => {
      const room = Math.ceil(el.getBoundingClientRect().height) + 24
      body.style.paddingBottom = `calc(var(--rf-bottom-offset) + var(--rf-bottom-lift) + var(--rf-bottom-dock) + ${room}px)`
    }
    fit()
    window.addEventListener("resize", fit)
    return () => {
      window.removeEventListener("resize", fit)
      body.style.paddingBottom = before
    }
  }, [visible])

  if (!visible) return null

  const dismiss = () => {
    writeCookie(NOTICE_COOKIE, "1", 60 * 60 * 24 * 365)
    setVisible(false)
  }

  return (
    <section
      ref={ref}
      aria-label="Privacy notice"
      data-testid="consent-notice"
      className="rf-shell-notice rf-privacy-notice rf-toast-in fixed inset-x-0 z-tabbar mx-auto flex w-[calc(100%-32px)] max-w-[560px] flex-col gap-3 rounded-btn border border-hairline-strong bg-canvas p-4"
    >
      <p className="text-note text-fg">
        {NOTICE_TEXT}{" "}
        <LocalizedClientLink href="/legal/privacy" className="underline">
          Privacy policy
        </LocalizedClientLink>
      </p>
      <div className="flex justify-end">
        <ActionButton size="sm" onClick={dismiss} data-testid="consent-notice-ok">
          OK
        </ActionButton>
      </div>
    </section>
  )
}
