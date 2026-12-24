import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { createReferralForOrder, reconcileOrder } from "../lib/affiliate/referrals"

// Affiliate referrals follow the order:
//  order.placed     -> create the referral from the cart's server-side attribution (idempotent, unique per order)
//  payment.captured -> the order may now be paid (Cash App after Mark paid, crypto after verification)
//  payment.refunded -> reduce the commission in proportion
//  order.canceled   -> reverse it
// All of them re-derive the state from the order, so a retried or out-of-order event cannot double-book. The hourly job
// (jobs/reconcile-affiliate-referrals.ts) repairs anything missed and applies the hold period.
type Data = { id: string }

export default async function affiliateReferral({ event, container }: SubscriberArgs<Data>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  try {
    if (event.name === "order.placed") {
      await createReferralForOrder(container, event.data.id)
      return
    }
    if (event.name === "order.canceled") {
      await reconcileOrder(container, event.data.id)
      return
    }
    // payment.captured / payment.refunded carry the payment id.
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "payment",
      fields: ["id", "payment_collection.order.id"],
      filters: { id: event.data.id },
    })
    const orderId = (data[0] as { payment_collection?: { order?: { id?: string } | null } | null } | undefined)
      ?.payment_collection?.order?.id
    if (orderId) {
      await reconcileOrder(container, orderId)
    }
  } catch (error) {
    logger.error(`[affiliate] ${event.name} handling failed: ${(error as Error).message}`)
    // order.placed is rethrown so the event bus can retry it (createReferralForOrder is idempotent). Whatever still fails
    // is recovered by the hourly job (recoverMissingReferrals); the other events are re-derived by it as well.
    if (event.name === "order.placed") {
      throw error
    }
  }
}

export const config: SubscriberConfig = {
  event: ["order.placed", "order.canceled", "payment.captured", "payment.refunded"],
  context: { subscriberId: "affiliate-referral" },
}
