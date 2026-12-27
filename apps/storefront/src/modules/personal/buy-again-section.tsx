"use client"

import type { BuyAgainCard, RecentOrder } from "@lib/data/recommendations"
import { useReorder } from "@lib/hooks/use-reorder"
import ActionButton from "@modules/design/components/action-button"
import { orderSource } from "./reorder-button"
import RecSection from "./rec-section"

/**
 * "Buy again" for a signed-in customer: their past products with the size last
 * bought (one tap adds it) and a button for the latest order with available items.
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

  const source = last && orderSource(last.display_id, last.placed_at)
  const label = last && `Buy again (${last.available_count})`

  return (
    <RecSection
      id="buy-again"
      title="Buy again"
      cards={cards}
      priority
      action={
        last && (
          <div>
            <p className="text-section-sub text-fg-muted">From {source}</p>
            <ActionButton
              variant="outline"
              size="sm"
              isLoading={pendingId === last.order_id}
              onClick={() => void reorder(last.order_id)}
              aria-label={`${label} from ${source}`}
              data-testid="reorder-last"
            >
              {label}
            </ActionButton>
          </div>
        )
      }
    />
  )
}
