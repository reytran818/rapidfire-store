"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { captureReferral } from "@lib/data/affiliate"
import { syncCartReferral } from "@lib/bag/actions"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import { useEffect } from "react"

/**
 * Renders nothing. On a page opened with ?ref=CODE it asks the backend to validate the code and remembers it in a
 * first-party cookie (last click wins). Whenever a bag exists it tells the backend which code that bag carries, so the
 * attribution is recorded server-side before checkout. Both calls are idempotent and silent.
 */
export function ReferralCapture({ cartId }: { cartId: string | null }) {
  const params = useSearchParams()
  const ref = params.get("ref")

  const requests = useRequestGeneration([ref, cartId])
  useEffect(() => {
    const current = requests.begin()
    ;(async () => {
      if (ref) {
        const key = `rf_ref_seen:${ref.toLowerCase()}`
        let seen = false
        try {
          seen = sessionStorage.getItem(key) === "1"
        } catch {}
        if (!seen) {
          const out = await captureReferral(ref)
          if (!current()) return
          if (out.valid) {
            try {
              sessionStorage.setItem(key, "1")
            } catch {}
          }
        }
      }
      if (current() && cartId) {
        const key = `rf_ref_cart:${cartId}:${ref ?? ""}`
        let done = false
        try {
          done = sessionStorage.getItem(key) === "1"
        } catch {}
        if (!done) {
          await syncCartReferral()
          if (!current()) return
          try {
            sessionStorage.setItem(key, "1")
          } catch {}
        }
      }
    })().catch(() => {
      // Keep background attribution silent and retryable. Cart writes reconcile before rejecting.
    })
    return () => {
      requests.invalidate()
    }
  }, [ref, cartId, requests])

  return null
}
