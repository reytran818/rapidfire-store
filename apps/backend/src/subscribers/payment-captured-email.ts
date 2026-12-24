import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { handlePaymentCaptured } from "../lib/email/order-emails"

// "Payment received" for payments confirmed after checkout (Cash App marked paid by staff).
export default async function paymentCapturedEmail({ event: { data }, container }: SubscriberArgs<{ id: string }>) {
  await handlePaymentCaptured(container, data.id)
}

export const config: SubscriberConfig = {
  event: "payment.captured",
  context: { subscriberId: "email-payment-captured" },
}
