import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { handleOrderPlaced } from "../lib/email/order-emails"

// Order confirmation to the customer + new-order alert to STAFF_ALERT_EMAILS.
export default async function orderPlacedEmail({ event: { data }, container }: SubscriberArgs<{ id: string }>) {
  await handleOrderPlaced(container, data.id)
}

export const config: SubscriberConfig = {
  event: "order.placed",
  context: { subscriberId: "email-order-placed" },
}
