import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { handlePaymentRefunded } from "../lib/email/status-emails"

// "Refund issued": one email per refund row. Event: payment.refunded ({ id: payment id }).
export default async function orderRefundedEmail({ event: { data }, container }: SubscriberArgs<{ id: string }>) {
  await handlePaymentRefunded(container, data.id)
}

export const config: SubscriberConfig = {
  event: "payment.refunded",
  context: { subscriberId: "email-order-refunded" },
}
