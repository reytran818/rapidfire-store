import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { isCompletablePurchase } from "../lib/octoswitch-purchases"

// Purchases younger than this are left to the buyer's return page.
const MIN_AGE_MS = 2 * 60 * 1000
// Purchases older than this are no longer retried.
const MAX_AGE_MS = 24 * 60 * 60 * 1000

// Completes any abandoned OctoSwitch purchase in state pending or prepared: the buyer paid on the hosted
// page but closed the tab before the storefront return page completed the
// cart. Uses the plugin's own completeBoundCart, which re-verifies the original
// payment and the cart review, runs completeCartWorkflow (so every cart
// completion hook still applies) and throws, leaving the cart untouched, when
// the payment is not held. Does nothing when the plugin is not registered.
export default async function completeAbandonedOctoswitch(
  container: MedusaContainer
) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  let octocart: any
  try {
    octocart = container.resolve("octocartBridge")
  } catch {
    return
  }
  const options = octocart?.options
  if (
    options?.enabledSandbox !== true ||
    !options.pay ||
    !options.hostAdapter ||
    !options.bindingSecret
  ) {
    return
  }

  const { completeBoundCart, OctoPayClient } = await import("@octopay/medusa")
  const client = new OctoPayClient(options.pay)
  const deps = {
    bridge: octocart,
    container,
    host: options.hostAdapter,
    bindingSecret: options.bindingSecret,
  }

  const now = Date.now()
  const purchases: any[] = await octocart.records("purchase")
  for (const purchase of purchases) {
    // Only purchases in a state that can legitimately complete; never
    // completed, retired (its hosted checkout was expired) or any other.
    if (!isCompletablePurchase(purchase)) {
      continue
    }
    const age = now - new Date(purchase.created_at).getTime()
    if (age < MIN_AGE_MS || age > MAX_AGE_MS) {
      continue
    }
    // Only purchases that opened a hosted checkout can have been paid.
    if (!(await octocart.receipt(purchase.id, "hosted_session"))) {
      continue
    }
    try {
      await completeBoundCart(deps as any, purchase.id, client)
      logger.info(
        `complete-abandoned-octoswitch: completed purchase ${purchase.id}`
      )
    } catch (error) {
      // Not paid yet, or held for recovery by the plugin: try again next run.
      logger.debug(
        `complete-abandoned-octoswitch: purchase ${purchase.id} not completed: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }
}

export const config = {
  name: "complete-abandoned-octoswitch",
  schedule: "*/5 * * * *",
}
