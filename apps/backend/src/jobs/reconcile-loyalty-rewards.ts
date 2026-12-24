import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { reconcileRewardsBatch } from "../lib/loyalty/earning"
import { settleHolds } from "../lib/loyalty/redemption"

// Hourly: earns cash back the events missed, releases pending credit whose hold period ended, applies late refunds and
// cancellations, turns reservations of placed carts into debits, releases stale reservations and returns the credit of
// cancelled orders. Idempotent; a pass that changes nothing writes nothing.
export default async function reconcileLoyaltyRewards(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const earn = await reconcileRewardsBatch(container).catch((error: Error) => {
    logger.error(`[rewards] reconcile failed: ${error.message}`)
    return { checked: 0, changed: 0, errors: 1, created: 0 }
  })
  const holds = await settleHolds(container).catch((error: Error) => {
    logger.error(`[rewards] settling holds failed: ${error.message}`)
    return { consumed: 0, released: 0, restored: 0 }
  })
  if (earn.changed || earn.errors || holds.consumed || holds.released || holds.restored) {
    logger.info(
      `[rewards] reconcile: checked ${earn.checked}, changed ${earn.changed} (new ${earn.created}), errors ${earn.errors}; holds consumed ${holds.consumed}, released ${holds.released}, credit restored ${holds.restored}`
    )
  }
}

export const config = {
  name: "reconcile-loyalty-rewards",
  schedule: "41 * * * *",
}
