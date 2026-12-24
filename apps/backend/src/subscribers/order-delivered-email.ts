import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { handleDeliveryCreated } from "../lib/email/status-emails"

// "Order delivered": only when staff mark a fulfilment delivered in the admin.
// Event: delivery.created ({ id: fulfillment id, no_notification }).
export default async function orderDeliveredEmail({
  event: { data },
  container,
}: SubscriberArgs<{ id: string; no_notification?: boolean }>) {
  await handleDeliveryCreated(container, data)
}

export const config: SubscriberConfig = {
  event: "delivery.created",
  context: { subscriberId: "email-order-delivered" },
}
