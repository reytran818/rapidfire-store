import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { ensureTaxInclusivePricing } from "../lib/tax/ensure-inclusive"

// Makes the USD prices of the US region tax-inclusive (see lib/tax/price-preferences.ts). Safe to repeat.
//
//   npx medusa exec ./src/scripts/enable-tax-inclusive-pricing.ts
export default async function enableTaxInclusivePricing({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const plan = await ensureTaxInclusivePricing(container)
  logger.info(`USD prices tax-inclusive: ${plan.create.length} created, ${plan.update.length} switched, ${plan.unchanged} already set`)
}
