"use client"

import {
  getForYou,
  onRecentlyViewedChange,
  readRecentlyViewed,
  type ForYou,
} from "@lib/data/recommendations"
import { useAgeOk } from "@lib/hooks/use-age-ok"
import { useState } from "react"
import { useRecommendationRefresh } from "@lib/revalidation/recommendation-refresh"
import RecSection from "./rec-section"

type ForYouSectionProps = {
  /** Signed-in customers: the server already fetched it with their token. */
  initial?: ForYou | null
}

/**
 * "Picks for you" on the home page. For a signed-in customer it renders what the
 * server fetched. For a returning shopper who has browsed (recently viewed
 * ids exist) it asks the backend with those ids. A brand-new visitor with no
 * history gets nothing here (the menu below is already the popular list), so
 * the rail never shows generic "popular" cards dressed up as personal.
 */
export default function ForYouSection({ initial }: ForYouSectionProps) {
  const [guest, setGuest] = useState<ForYou | null>(null)
  const ageOk = useAgeOk()
  const hasInitial = initial !== undefined && initial !== null

  useRecommendationRefresh(async (current) => {
    if (hasInitial || !ageOk) return
    const viewed = readRecentlyViewed()
    if (viewed.length === 0) return
    const result = await getForYou({ viewed, limit: 12 })
    if (current()) setGuest(result.personalized ? result : null)
  }, () => setGuest(null), [hasInitial, ageOk], onRecentlyViewedChange)

  const picks = initial ?? guest
  const basedOn = picks?.based_on
  const reason = basedOn?.purchases
    ? basedOn.viewed ? "Based on what you bought and browsed." : "Based on what you bought."
    : basedOn?.viewed ? "Based on what you browsed." : undefined

  return (
    <RecSection
      id="for-you"
      title="Picks for you"
      subtitle={reason}
      cards={picks?.items ?? []}
    />
  )
}
