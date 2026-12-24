import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { sweepCryptoCaptures } from "../modules/crypto-payment/lib/capture-container"

// A crypto payment is verified when its order is placed (authorized at checkout), so
// capture it right away. A failure is logged and alerted here; the job retries it.
export default async function cryptoCaptureOrderPlaced({
  event: { data },
  container,
}: SubscriberArgs<{ id: string }>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    await sweepCryptoCaptures(container, { orderId: data.id, limit: 20 })
  } catch (error) {
    logger.error(`[crypto-capture] order ${data.id}: ${(error as Error).message}; the job will retry`)
  }
}

export const config: SubscriberConfig = {
  event: "order.placed",
  context: { subscriberId: "crypto-capture-order" },
}
