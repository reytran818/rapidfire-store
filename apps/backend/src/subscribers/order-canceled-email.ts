import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { handleOrderCanceled } from "../lib/email/order-emails"

export default async function orderCanceledEmail({ event: { data }, container }: SubscriberArgs<{ id: string }>) {
  await handleOrderCanceled(container, data.id)
}

export const config: SubscriberConfig = {
  event: "order.canceled",
  context: { subscriberId: "email-order-canceled" },
}
