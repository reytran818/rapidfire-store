import { MedusaService } from "@medusajs/framework/utils"
import Deal from "./models/deal"
import DealsSetting from "./models/deals-setting"
import {
  DEFAULT_DEALS_FEES_SETTINGS,
  DealsFeesSettings,
  normaliseSettings,
} from "../../lib/pricing-rules/settings"

class DealsModuleService extends MedusaService({
  Deal,
  DealsSetting,
}) {
  /** The settings; the (all OFF) defaults when staff never saved any. */
  async getSettings(): Promise<DealsFeesSettings> {
    const [row] = await this.listDealsSettings({ key: "default" }, { take: 1 })
    return row ? normaliseSettings(row as unknown as Record<string, unknown>) : { ...DEFAULT_DEALS_FEES_SETTINGS }
  }

  /** Merges a patch into the settings and stores the whole row. */
  async saveSettings(patch: Partial<DealsFeesSettings>): Promise<DealsFeesSettings> {
    const current = await this.getSettings()
    const next = normaliseSettings({ ...current, ...patch })
    const [row] = await this.listDealsSettings({ key: "default" }, { take: 1 })
    if (row) {
      await this.updateDealsSettings({ key: "default", ...next } as never)
    } else {
      await this.createDealsSettings({ key: "default", ...next } as never)
    }
    return next
  }
}

export default DealsModuleService
