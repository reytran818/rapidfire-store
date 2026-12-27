"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { useBag } from "@lib/context/bag-context"
import { useToast } from "@lib/context/toast-context"
import { reorderAction } from "@lib/bag/reorder"
import { haptic } from "@lib/motion/tokens"
import { useCallback, useState } from "react"

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/**
 * One-tap reorder. Calls the `reorderAction` server action (which revalidates
 * the cart tag and sets the cart cookie), then tells the shopper what happened
 * in a toast: what was added with a "View cart" action, what was skipped or
 * lowered because of stock. Returns `{ reorder, pendingId }`.
 */
export function useReorder() {
  const bag = useBag()
  const toast = useToast()
  const [pendingId, setPendingId] = useState<string | null>(null)

  const requests = useRequestGeneration()
  const reorder = useCallback(
    async (orderId: string) => {
      if (pendingId) return
      const current = requests.begin()
      setPendingId(orderId)
      try {
        const result = await reorderAction(orderId).catch(
          () => ({ ok: false as const, status: 0, message: "We lost contact with the store. Check your cart before adding again.", notice: undefined })
        )
        // About the cart that was there before, so it is told wherever the shopper is by now.
        if (result.notice) toast.show({ message: result.notice, duration: 7000 })
        if (!current()) return
        if (!result.ok) {
          toast.show({
            tone: "error",
            message: result.message || "We couldn’t confirm the change. Check your cart before adding again.",
          })
          return
        }
        const units = result.added.reduce((sum, l) => sum + l.quantity, 0)
        if (units === 0) {
          toast.show({
            tone: "error",
            message: "We couldn’t add those items. Check your cart before trying again.",
          })
          return
        }
        haptic()
        toast.show({
          message: `Added ${units} ${plural(units, "item", "items")} to your cart`,
          action: { label: "View cart", onClick: bag.openBag },
        })
        const failed = result.skipped.filter((line) => line.reason === "could_not_add").length
        const skipped = result.skipped.length - failed
        const lowered = result.adjusted.length
        if (skipped > 0 || lowered > 0 || failed > 0) {
          const parts = [
            skipped > 0
              ? `${skipped} ${plural(skipped, "item is", "items are")} no longer available`
              : null,
            lowered > 0
              ? `${lowered} ${plural(lowered, "quantity was", "quantities were")} lowered to what is in stock`
              : null,
            failed > 0
              ? `${failed} ${plural(failed, "item", "items")} couldn’t be added. Check your cart before trying again`
              : null,
          ].filter(Boolean)
          toast.show({ message: `${parts.join(", ")}.`, duration: 7000 })
        }
      } finally {
        if (current()) setPendingId(null)
      }
    },
    [pendingId, bag.openBag, toast, requests]
  )

  return { reorder, pendingId }
}
