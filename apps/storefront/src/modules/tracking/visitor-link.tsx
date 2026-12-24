"use client"

import { useAgeOk } from "@lib/hooks/use-age-ok"
import { readCookie, VISITOR_COOKIE } from "@lib/tracking/storage"
import { track } from "@lib/tracking/track"
import { useEffect } from "react"

const LINKED_KEY = "rf:vlinked"

/**
 * While a customer is signed in, tells the server once per browser session
 * which visitor this browser is, so Medusa can link the two. The customer is
 * never sent: the server reads it from the sign-in cookie. Renders nothing.
 */
export default function VisitorLink({ signedIn = true, enabled }: { signedIn?: boolean; enabled: boolean }) {
  const ageOk = useAgeOk()

  useEffect(() => {
    if (!signedIn || !enabled || !ageOk) return
    let tries = 0
    let timer: number | undefined
    const attempt = () => {
      // The visitor cookie appears when the tracking engine starts (after first paint).
      const vid = readCookie(VISITOR_COOKIE)
      if (!vid || !/^[a-f0-9]{32}$/.test(vid)) {
        if (++tries < 15) timer = window.setTimeout(attempt, 1000)
        return
      }
      try {
        if (window.sessionStorage.getItem(LINKED_KEY) === vid) return
        window.sessionStorage.setItem(LINKED_KEY, vid)
      } catch {
        // no storage: link again next time, it is idempotent
      }
      void fetch("/api/vt/link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ visitor_id: vid }),
        keepalive: true,
      })
        .then((res) => (res.status === 200 ? res.json() : null))
        .then((answer: { kind?: string } | null) => {
          if (answer?.kind === "signup") track({ type: "sign_up" })
          else if (answer?.kind === "login") track({ type: "login" })
        })
        .catch(() => {})
    }
    timer = window.setTimeout(attempt, 1500)
    return () => window.clearTimeout(timer)
  }, [signedIn, enabled, ageOk])

  return null
}
