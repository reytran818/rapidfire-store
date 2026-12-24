import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { type PreferencePlan, planPricePreferences, wantedFor } from "./price-preferences"

const CURRENCY = "usd"

/**
 * Makes the USD prices of the US region tax-inclusive. Idempotent (a second run changes nothing), touches
 * price preferences only (no price, region, tax rate or order is edited), and never lowers anything:
 * rows for other currencies and regions are left as they are.
 */
export async function ensureTaxInclusivePricing(container: MedusaContainer): Promise<PreferencePlan> {
  const pricing = container.resolve(Modules.PRICING) as any
  const region = container.resolve(Modules.REGION) as any
  const regions: Array<{ id: string; currency_code: string }> = await region.listRegions({ currency_code: CURRENCY }, { select: ["id", "currency_code"] })
  const wanted = wantedFor(
    CURRENCY,
    regions.map((r) => r.id)
  )
  const existing = await pricing.listPricePreferences({}, { take: null })
  const plan = planPricePreferences(existing, wanted)
  if (plan.create.length) {
    await pricing.createPricePreferences(plan.create.map((w) => ({ ...w, is_tax_inclusive: true })))
  }
  for (const id of plan.update) {
    await pricing.updatePricePreferences(id, { is_tax_inclusive: true })
  }
  return plan
}
