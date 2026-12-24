import { markOrderFulfillmentAsDeliveredWorkflow } from "@medusajs/core-flows"
import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { assertPaidForFulfillment } from "../../modules/cashapp-payment/lib/fulfillment-guard"
import {
  fulfilOrder,
  loadOrderForActions,
  orderActionLockKey,
  shipOrder,
} from "../staff/order-actions"
import { deliveryService } from "./guard"
import { orderDelivery } from "./orders"

export type DispatchInput = {
  order_id: string
  actor: string
  action: "out" | "delivered" | "move"
  eta?: string | null
  start?: string
}
export async function dispatchOrder(
  container: MedusaContainer,
  input: DispatchInput,
) {
  const locking = container.resolve(Modules.LOCKING)
  return locking.execute(
    input.action === "move"
      ? orderActionLockKey(input.order_id)
      : `delivery:order:${input.order_id}`,
    async () => {
      const hold = await orderDelivery(container, input.order_id, true)
      if (!hold || hold.released_at)
        throw new MedusaError(
          MedusaError.Types.NOT_FOUND,
          "No delivery window on this order",
        )
      const order = await loadOrderForActions(container, input.order_id)
      if (order.status === "canceled")
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Order is canceled",
        )
      if (input.action === "move") {
        if (order.fulfillments.some((f) => !f.canceled_at && f.shipped_at))
          throw new MedusaError(
            MedusaError.Types.NOT_ALLOWED,
            "An order already out for delivery cannot change windows",
          )
        return deliveryService(container).mutate({
          action: "move",
          cart_id: hold.cart_id,
          order_id: order.id,
          zip: hold.zip,
          start: input.start,
        })
      }
      await assertPaidForFulfillment(container, order.id)
      if (input.action === "out") {
        await deliveryService(container).updateDeliveryHolds({
          id: hold.id,
          eta: input.eta ?? null,
        })
        await fulfilOrder(container, order.id, input.actor, {
          noNotification: true,
        })
        await shipOrder(container, order.id, input.actor, {
          noNotification: false,
        })
      } else {
        const active = order.fulfillments.filter((f) => !f.canceled_at)
        if (!active.length || active.some((f) => !f.shipped_at))
          throw new MedusaError(
            MedusaError.Types.NOT_ALLOWED,
            "Mark the order out for delivery first",
          )
        for (const f of active.filter((f) => !f.delivered_at)) {
          await markOrderFulfillmentAsDeliveredWorkflow(container).run({
            input: {
              orderId: order.id,
              fulfillmentId: f.id,
              no_notification: false,
            },
          })
        }
      }
      return deliveryService(container).hold(hold.cart_id)
    },
    { timeout: 30 },
  )
}
