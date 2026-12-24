import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { isLegacyOrder } from "../email/order-view"
import { staffService, type Scope } from "./service"

// Parity O11: a canceled order that took money needs a person to contact the customer (refund by hand, explain).
// When an order is canceled and any money was captured on it, flag it "rep follow-up" for the staff queue. An unpaid
// order canceled (customer never paid, Cash App auto-cancel) is not flagged: it needs nobody; staff can still flag
// any canceled order from its page. Imported history is never flagged. Idempotent: one flag row per order.

type QueryLike = { graph: (a: { entity: string; fields: string[]; filters: Record<string, unknown> }) => Promise<{ data: Array<Record<string, any>> }> }

/** Pure: did this order take any money? */
export function hadCapturedMoney(order: { payment_collections?: Array<{ captured_amount?: unknown; payments?: Array<{ captured_at?: unknown }> | null }> | null }): boolean {
  return (order.payment_collections ?? []).some(
    (pc) => Number(pc.captured_amount ?? 0) > 0 || (pc.payments ?? []).some((p) => !!p.captured_at)
  )
}

export async function flagCanceledPaidOrder(scope: Scope, orderId: string): Promise<"flagged" | "skipped"> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as QueryLike
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "metadata", "custom_display_id", "payment_collections.captured_amount", "payment_collections.payments.captured_at"],
    filters: { id: orderId },
  })
  const order = data[0]
  if (!order || isLegacyOrder(order as never) || !hadCapturedMoney(order)) {
    return "skipped"
  }
  const service = staffService(scope)
  const [existing] = await service.listStaffFlags({ target_type: "order", target_id: orderId, flag: "rep_follow_up" }, { take: 1 })
  if (existing) {
    return "skipped"
  }
  await service.createStaffFlags({
    target_type: "order",
    target_id: orderId,
    flag: "rep_follow_up",
    set_by: null,
    reason: "Paid order was canceled: check the refund and contact the customer",
  })
  return "flagged"
}
