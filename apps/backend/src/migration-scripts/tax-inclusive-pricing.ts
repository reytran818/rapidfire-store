import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ensureTaxInclusivePricing } from "../lib/tax/ensure-inclusive"

// Owner decision 2026-10-17: prices are tax-inclusive and checkout adds no tax line. Runs once per
// database during `medusa db:migrate` (after initial-data-seed, which creates the price preferences).
// Idempotent and data-safe: it only flips the USD price preferences; nothing a shopper pays changes
// while the US tax rate is 0%. src/scripts/enable-tax-inclusive-pricing.ts runs the same step by hand.
export default async function taxInclusivePricing({ container }: { container: MedusaContainer }) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const plan = await ensureTaxInclusivePricing(container)
  logger.info(`[tax] USD prices tax-inclusive: ${plan.create.length} created, ${plan.update.length} switched, ${plan.unchanged} already set`)
}
