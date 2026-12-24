import type { IPromotionModuleService, MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { DEALS_MODULE } from "../../modules/deals"
import type DealsModuleService from "../../modules/deals/service"
import { syncFirstOrderPromotion } from "../pricing-rules/first-order-promotion"
import { DEAL_SEEDS } from "./config"

export type SeedResult = {
  settings_created: boolean
  deals_created: string[]
  deals_existing: string[]
  first_order_promotion: { id: string; status: string; created: boolean }
  fire20_note_added: boolean
}

/**
 * Idempotent: creates the (all OFF) settings row, the six previous-app deals as DRAFTS, the first-order
 * shipping promotion as a draft, and records on FIRE20 that its $100 cap is now enforced by the settings.
 * Never activates anything and never touches a row that already exists.
 */
export async function seedDealsAndFees(container: MedusaContainer): Promise<SeedResult> {
  const service = container.resolve(DEALS_MODULE) as DealsModuleService
  const [settingsRow] = await service.listDealsSettings({ key: "default" }, { take: 1 })
  if (!settingsRow) {
    await service.saveSettings({})
  }
  const existing = new Set((await service.listDeals({}, { take: 200 })).map((d) => d.id))
  const created: string[] = []
  for (const seed of DEAL_SEEDS) {
    if (existing.has(seed.id)) {
      continue
    }
    await service.createDeals({ ...seed, status: "draft", excluded: seed.excluded ?? null, legacy_id: seed.legacy_id ?? null } as never)
    created.push(seed.id)
  }
  const settings = await service.getSettings()
  const promotion = await syncFirstOrderPromotion(container, settings)

  const promotions = container.resolve(Modules.PROMOTION) as IPromotionModuleService
  const [fire20] = await promotions.listPromotions({ code: "FIRE20" }, { take: 1 })
  let noted = false
  if (fire20 && !(fire20.metadata as Record<string, unknown> | null)?.cap_enforced_by) {
    await promotions.updatePromotions({
      id: fire20.id,
      metadata: { ...(fire20.metadata ?? {}), cap_enforced_by: "deals-fees settings (promotion caps)", cap_cents: 10000 },
    })
    noted = true
  }
  return {
    settings_created: !settingsRow,
    deals_created: created,
    deals_existing: DEAL_SEEDS.map((d) => d.id).filter((id) => existing.has(id)),
    first_order_promotion: promotion,
    fire20_note_added: noted,
  }
}
