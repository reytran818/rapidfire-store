"use client"

import { useBag } from "@lib/context/bag-context"
import { useStaticSearchParams as useSearchParams } from "@lib/hooks/use-url-search"
import dynamic from "next/dynamic"
import { useEffect, useState } from "react"

// Only needed on a page opened with ?ref= or while a bag exists (the bag arrives from the shell after hydration).
const ReferralCapture = dynamic(() => import("./referral-capture").then((m) => m.ReferralCapture), { ssr: false })

export default function ShellReferralCapture() {
  const cartId = useBag().cart?.id ?? null
  const ref = useSearchParams().get("ref")
  // The server never has a bag here, but /api/shell can answer before this Suspense boundary hydrates: rendering the
  // capture in the hydration pass then differs from the server HTML (React error 418 with a populated cart). It mounts
  // after hydration instead; it renders no markup, so nothing visible waits for it.
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => setHydrated(true), [])
  return hydrated && (ref || cartId) ? <ReferralCapture cartId={cartId} /> : null
}
