"use client"

import {
  getForYou,
  onRecentlyViewedChange,
  readRecentlyViewed,
  type ForYou,
  type RecommendationCard,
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
 * "For you" on the home page. For a signed-in customer it renders what the
 * server fetched. For a returning shopper who has browsed (recently viewed
 * ids exist) it asks the backend with those ids. A brand-new visitor with no
 * history gets nothing here (the menu below is already the popular list), so
 * the rail never shows generic "popular" cards dressed up as personal.
 */
export default function ForYouSection({ initial }: ForYouSectionProps) {
  const [cards, setCards] = useState<RecommendationCard[]>([])
  const ageOk = useAgeOk()
  const hasInitial = initial !== undefined && initial !== null

  useRecommendationRefresh(async (current) => {
    if (hasInitial || !ageOk) return
    const viewed = readRecentlyViewed()
    if (viewed.length === 0) return
    const result = await getForYou({ viewed, limit: 12 })
    if (current()) setCards(result.personalized ? result.items : [])
  }, () => setCards([]), [hasInitial, ageOk], onRecentlyViewedChange)

  return (
    <RecSection
      id="for-you"
      title="For you"
      subtitle={
        hasInitial && initial?.based_on.purchases
          ? "Picked from what you have ordered and looked at."
          : "Picked from what you have looked at."
      }
      cards={hasInitial ? initial?.items ?? [] : cards}
    />
  )
}
