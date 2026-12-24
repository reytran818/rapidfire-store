import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { handleShipmentCreated } from "../lib/email/order-emails"

// Shipped email with tracking. Event: shipment.created ({ id: fulfillment id, no_notification }).
export default async function shipmentCreatedEmail({
  event: { data },
  container,
}: SubscriberArgs<{ id: string; no_notification?: boolean }>) {
  await handleShipmentCreated(container, data)
}

export const config: SubscriberConfig = {
  event: "shipment.created",
  context: { subscriberId: "email-shipment-created" },
}
