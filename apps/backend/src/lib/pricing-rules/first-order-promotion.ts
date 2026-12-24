import type { IPromotionModuleService, MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { FIRST_ORDER_CONTEXT_KEY, FIRST_ORDER_PROMOTION_CODE } from "./first-order"
import type { DealsFeesSettings } from "./settings"

// First-order free shipping is a real Medusa AUTOMATIC promotion on the shipping method (100% off),
// so it is recomputed on every cart refresh and shows as a discount everywhere. Its rules:
//   rf_first_order = "true"       a server-computed fact (src/lib/promotion-context.ts)
//   item_subtotal  >= threshold   the items before any discount, in dollars
// The "Deals & fees" settings own it: this function makes the promotion match the settings.

export const FIRST_ORDER_PROMOTION_MARKER = "rapidfire-first-order-shipping"

function thresholdValue(cents: number): string {
  return (cents / 100).toFixed(2).replace(/\.00$/, "")
}

export async function syncFirstOrderPromotion(
  container: Pick<MedusaContainer, "resolve">,
  settings: Pick<DealsFeesSettings, "first_order_free_shipping_enabled" | "first_order_min_subtotal_cents">
): Promise<{ id: string; status: string; created: boolean }> {
  const promotions = container.resolve(Modules.PROMOTION) as IPromotionModuleService
  const status = settings.first_order_free_shipping_enabled ? "active" : "draft"
  const threshold = thresholdValue(settings.first_order_min_subtotal_cents)
  const [existing] = await promotions.listPromotions(
    { code: FIRST_ORDER_PROMOTION_CODE },
    { take: 1, relations: ["rules", "rules.values", "application_method"] }
  )
  if (!existing) {
    const created = await promotions.createPromotions({
      code: FIRST_ORDER_PROMOTION_CODE,
      type: "standard",
      status,
      is_automatic: true,
      is_tax_inclusive: false,
      application_method: {
        type: "percentage",
        target_type: "shipping_methods",
        allocation: "each",
        max_quantity: 1,
        value: 100,
        currency_code: "usd",
      },
      rules: [
        { attribute: FIRST_ORDER_CONTEXT_KEY, operator: "eq", values: ["true"] },
        { attribute: "item_subtotal", operator: "gte", values: [threshold] },
      ],
      metadata: { system: FIRST_ORDER_PROMOTION_MARKER, note: "Managed by Deals & fees settings; do not edit by hand." },
    })
    return { id: created.id, status, created: true }
  }
  if (existing.status !== status) {
    await promotions.updatePromotions({ id: existing.id, status })
  }
  const rules = (existing.rules ?? []) as Array<{ id: string; attribute: string; values?: Array<{ value: string }> }>
  const thresholdRule = rules.find((r) => r.attribute === "item_subtotal")
  const current = thresholdRule?.values?.[0]?.value
  if (!thresholdRule || Number(current) !== Number(threshold)) {
    if (thresholdRule) {
      await promotions.removePromotionRules(existing.id, [thresholdRule.id])
    }
    await promotions.addPromotionRules(existing.id, [{ attribute: "item_subtotal", operator: "gte", values: [threshold] }])
  }
  return { id: existing.id, status, created: false }
}
