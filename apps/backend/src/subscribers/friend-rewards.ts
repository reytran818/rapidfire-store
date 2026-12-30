import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { OrderWorkflowEvents } from "@medusajs/framework/utils"
import { orderIdOfPayment } from "../lib/loyalty/earning"
import { reconcileFriendOrder } from "../lib/friend-rewards/reconcile"

export default async function friendRewards({ event, container }: SubscriberArgs<{ id?: string; order_id?: string }>) {
  const order = event.name === OrderWorkflowEvents.RETURN_RECEIVED ? event.data.order_id
    : event.name.startsWith("payment.") && event.data.id ? await orderIdOfPayment(container, event.data.id) : event.data.id
  if (order) await reconcileFriendOrder(container, order)
}

export const config: SubscriberConfig = {
  event: ["order.placed", "order.canceled", "payment.captured", "payment.refunded", OrderWorkflowEvents.RETURN_RECEIVED],
  context: { subscriberId: "friend-rewards" },
}
