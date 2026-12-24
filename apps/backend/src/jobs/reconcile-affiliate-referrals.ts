import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { reconcileOpenReferrals, recoverMissingReferrals } from "../lib/affiliate/referrals"

// Hourly: creates referrals that were missed, re-derives every open referral from its order (payment, refunds, cancellation) and approves the ones that are
// paid and past the hold period. Idempotent; a run that changes nothing writes nothing.
export default async function reconcileAffiliateReferrals(container: MedusaContainer) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  // First: referrals the order.placed handler missed (its failure is rethrown, but a retry may never come).
  const recovered = await recoverMissingReferrals(container).catch((error: Error) => {
    logger.error(`[affiliate] recovering missed referrals failed: ${error.message}`)
    return { checked: 0, recovered: 0 }
  })
  if (recovered.recovered) {
    logger.warn(`[affiliate] recovered ${recovered.recovered} referral(s) the order.placed handler missed`)
  }
  const result = await reconcileOpenReferrals(container)
  if (result.changed || result.errors) {
    logger.info(`[affiliate] reconcile: checked ${result.checked}, changed ${result.changed}, errors ${result.errors}`)
  }
}

export const config = {
  name: "reconcile-affiliate-referrals",
  schedule: "17 * * * *",
}
