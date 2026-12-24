"use client"

import type { BuyAgainCard, RecentOrder } from "@lib/data/recommendations"
import { useReorder } from "@lib/hooks/use-reorder"
import ActionButton from "@modules/design/components/action-button"
import RecSection from "./rec-section"

/**
 * "Buy again" for a signed-in customer: their past products with the size last
 * bought (one tap adds it) and a "Reorder last order" button that adds every
 * line of their latest order that is still available.
 */
export default function BuyAgainSection({
  cards,
  recentOrders,
}: {
  cards: BuyAgainCard[]
  recentOrders: RecentOrder[]
}) {
  const { reorder, pendingId } = useReorder()
  const last = recentOrders.find((o) => o.available_count > 0)

  return (
    <RecSection
      id="buy-again"
      title="Buy again"
      subtitle="Your usual picks, in the size you bought last."
      cards={cards}
      priority
      action={
        last && (
          <ActionButton
            variant="outline"
            size="sm"
            isLoading={pendingId === last.order_id}
            onClick={() => void reorder(last.order_id)}
            data-testid="reorder-last"
          >
            Reorder last order ({last.available_count})
          </ActionButton>
        )
      }
    />
  )
}
