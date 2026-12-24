import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { flagCanceledPaidOrder } from "../lib/staff/follow-up"

// Parity O11: a canceled order that had been paid goes on the staff follow-up queue (Order tools page).
export default async function staffOrderCanceled({ event: { data }, container }: SubscriberArgs<{ id: string }>) {
  try {
    await flagCanceledPaidOrder(container, data.id)
  } catch (error) {
    ;(container.resolve(ContainerRegistrationKeys.LOGGER) as { warn(m: string): void }).warn(
      `[staff] could not flag canceled order ${data.id} for follow-up: ${(error as Error).message?.slice(0, 200)}`
    )
  }
}

export const config: SubscriberConfig = {
  event: "order.canceled",
  context: { subscriberId: "staff-order-canceled" },
}
