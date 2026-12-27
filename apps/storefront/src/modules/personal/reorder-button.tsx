"use client"

import { formatOrderDate } from "@lib/util/order-date"
import { useReorder } from "@lib/hooks/use-reorder"
import ActionButton from "@modules/design/components/action-button"
import type { ComponentProps } from "react"

export function orderSource(displayId: string | number | null | undefined, placedAt?: string | Date | null) {
  if (displayId != null && displayId !== "") return `order #${displayId}`
  const date = formatOrderDate(placedAt)
  return date ? `your ${date} order` : "your previous order"
}

/** "Add to cart" for one past order (account lists). */
export default function ReorderButton({
  orderId,
  displayId,
  placedAt,
  label = "Add to cart",
  className,
  variant = "primary",
}: {
  orderId: string
  displayId?: string | number
  placedAt?: string | Date
  label?: string
  className?: string
  variant?: ComponentProps<typeof ActionButton>["variant"]
}) {
  const { reorder, pendingId } = useReorder()
  return (
    <ActionButton
      variant={variant}
      size="sm"
      className={className}
      isLoading={pendingId === orderId}
      onClick={() => void reorder(orderId)}
      aria-label={`${label} from ${orderSource(displayId, placedAt)}`}
      data-testid="reorder-button"
    >
      {label}
    </ActionButton>
  )
}
