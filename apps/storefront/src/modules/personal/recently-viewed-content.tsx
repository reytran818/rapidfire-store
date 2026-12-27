"use client"

import {
  getRecentlyViewedCards,
  onRecentlyViewedChange,
  readRecentlyViewed,
  type RecommendationCard,
} from "@lib/data/recommendations"
import { useAgeOk } from "@lib/hooks/use-age-ok"
import { useState } from "react"
import { useRecommendationRefresh } from "@lib/revalidation/recommendation-refresh"
import RecSection from "./rec-section"

/**
 * "Take another look": product ids kept in localStorage (the server never stores
 * them), turned into cards by the backend. Hidden until there is something to
 * show, and on a product page the current product is left out.
 */
export default function RecentlyViewedSection({ excludeId }: { excludeId?: string }) {
  const [cards, setCards] = useState<RecommendationCard[]>([])
  const ageOk = useAgeOk()

  useRecommendationRefresh(async (current) => {
    if (!ageOk) return
    const ids = readRecentlyViewed().filter((id) => id !== excludeId)
    if (ids.length === 0) return
    const result = await getRecentlyViewedCards(ids)
    if (current()) setCards(result.slice(0, 12))
  }, () => setCards([]), [excludeId, ageOk], onRecentlyViewedChange)

  return (
    <RecSection
      id="recently-viewed"
      title="Take another look"
      subtitle="Recently viewed on this device."
      cards={cards}
    />
  )
}
