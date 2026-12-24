import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys, OrderWorkflowEvents } from "@medusajs/framework/utils"
import { orderIdOfPayment, reconcileOrderRewards } from "../lib/loyalty/earning"
import { consumeRedemptionForOrder, restoreRedemptionForOrder } from "../lib/loyalty/redemption"

// Rewards follow the order (see "Loyalty" in CLAUDE.md):
//  order.placed     -> store credit the cart carried is debited from the ledger (idempotent: redeem:<order>)
//  payment.captured -> the order may now be paid: cash back is earned (Cash App only after Mark paid, crypto after verification)
//  order.return_received -> recorded item loss reduces the earning even without a cash refund
//  payment.refunded -> cash back is reduced in proportion to the item value refunded
//  order.canceled   -> redeemed credit is returned and earned cash back reversed
// Each handler re-derives its state from the order, so a retried or out-of-order event cannot double-book; the hourly
// job (jobs/reconcile-loyalty-rewards.ts) repairs anything missed.
type Data = { id?: string; order_id?: string }

export default async function loyaltyRewards({ event, container }: SubscriberArgs<Data>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    if (event.name === OrderWorkflowEvents.RETURN_RECEIVED) {
      if (event.data.order_id) await reconcileOrderRewards(container, event.data.order_id)
      return
    }
    if (!event.data.id) return
    if (event.name === "order.placed") {
      await consumeRedemptionForOrder(container, event.data.id)
      // An order paid at placement (a captured test or card payment) earns at once; others wait for payment.captured.
      await reconcileOrderRewards(container, event.data.id)
      return
    }
    if (event.name === "order.canceled") {
      await restoreRedemptionForOrder(container, event.data.id)
      await reconcileOrderRewards(container, event.data.id)
      return
    }
    const orderId = await orderIdOfPayment(container, event.data.id)
    if (orderId) {
      await reconcileOrderRewards(container, orderId)
    }
  } catch (error) {
    logger.error(`[rewards] ${event.name} handling failed: ${(error as Error).message}`)
    // Payment reads and reversals must remain retryable too; recovery is a second line of repair.
    throw error
  }
}

export const config: SubscriberConfig = {
  event: ["order.placed", "order.canceled", "payment.captured", "payment.refunded", OrderWorkflowEvents.RETURN_RECEIVED],
  context: { subscriberId: "loyalty-rewards" },
}
