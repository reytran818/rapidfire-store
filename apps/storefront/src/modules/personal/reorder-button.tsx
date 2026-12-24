"use client"

import { useReorder } from "@lib/hooks/use-reorder"
import ActionButton from "@modules/design/components/action-button"
import type { ComponentProps } from "react"

/** "Reorder" for one past order (account lists). */
export default function ReorderButton({
  orderId,
  label = "Reorder",
  className,
  variant = "primary",
}: {
  orderId: string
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
      data-testid="reorder-button"
    >
      {label}
    </ActionButton>
  )
}
