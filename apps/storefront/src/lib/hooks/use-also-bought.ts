"use client"

import { getAlsoBought, type RecommendationCard } from "@lib/data/recommendations"
import { useState } from "react"
import { useRecommendationRefresh } from "@lib/revalidation/recommendation-refresh"

/**
 * "Customers also bought" cards from the public endpoint. Fetch on each product
 * change, activation, route refresh or focus so mounted rails cannot retain old prices.
 * `enabled` lets the bag wait until it is open. Resolves to [] on failure.
 */
export function useAlsoBought(productId: string | null | undefined, enabled = true) {
  const [cards, setCards] = useState<RecommendationCard[]>([])
  useRecommendationRefresh(async (current) => {
    if (!productId || !enabled) return
    const result = await getAlsoBought(productId, { limit: 10 })
    if (current()) setCards(result)
  }, () => setCards([]), [productId, enabled])
  return cards
}
