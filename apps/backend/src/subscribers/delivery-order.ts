import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { orderDelivery } from "../lib/delivery/orders"
import { deliveryService } from "../lib/delivery/guard"

export default async function deliveryOrder({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const hold = await orderDelivery(
    container,
    event.data.id,
    event.name === "order.placed",
  )
  if (hold && event.name === "order.canceled")
    await deliveryService(container).mutate({
      action: "cancel",
      cart_id: hold.cart_id,
    })
}
export const config: SubscriberConfig = {
  event: ["order.placed", "order.canceled"],
  context: { subscriberId: "delivery-order" },
}
