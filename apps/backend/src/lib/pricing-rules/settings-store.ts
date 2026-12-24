import type { MedusaContainer } from "@medusajs/framework/types"
import { isCryptoPaymentsEnabled } from "../crypto-payments"
import { DEALS_MODULE } from "../../modules/deals"
import type DealsModuleService from "../../modules/deals/service"
import { DealsFeesSettings, normaliseSettings } from "./settings"

/** The current "Deals & fees" settings (defaults, all OFF, when staff never saved any). */
export async function loadDealsFeesSettings(container: Pick<MedusaContainer, "resolve">): Promise<DealsFeesSettings> {
  const service = container.resolve(DEALS_MODULE) as DealsModuleService
  const settings = await service.getSettings()
  return isCryptoPaymentsEnabled() ? settings : { ...settings, crypto_discount_enabled: false }
}

export { normaliseSettings }
