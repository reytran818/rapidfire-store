import { MedusaService } from "@medusajs/framework/utils"
import type { ComparisonSettings } from "../../lib/pricing-rules/compare-sizes"
import Deal from "./models/deal"
import DealsSetting from "./models/deals-setting"
import SizeComparison from "./models/size-comparison"
import CartTip from "./models/cart-tip"
import { DEFAULT_CART_TIP, type CartTipSettings } from "../../lib/pricing-rules/cart-tip-settings"
import {
  DEFAULT_DEALS_FEES_SETTINGS,
  DealsFeesSettings,
  normaliseSettings,
} from "../../lib/pricing-rules/settings"

class DealsModuleService extends MedusaService({
  Deal,
  DealsSetting,
  SizeComparison,
  CartTip,
}) {
  async getCartTip(): Promise<CartTipSettings> {
    const [row] = await this.listCartTips({ key: "default" }, { take: 1 })
    if (!row) return DEFAULT_CART_TIP
    return {
      enabled: row.enabled,
      max_price_cents: row.max_price_cents,
      excluded_product_handles: Array.isArray(row.excluded_product_handles) ? (row.excluded_product_handles as string[]) : [],
      excluded_category_handles: Array.isArray(row.excluded_category_handles) ? (row.excluded_category_handles as string[]) : [],
    }
  }

  async saveCartTip(settings: CartTipSettings) {
    const [row] = await this.listCartTips({ key: "default" }, { take: 1 })
    const json = (list: string[]) => list as unknown as Record<string, unknown>
    const data = { key: "default", enabled: settings.enabled, max_price_cents: settings.max_price_cents, excluded_product_handles: json(settings.excluded_product_handles), excluded_category_handles: json(settings.excluded_category_handles) }
    if (row) await this.updateCartTips(data)
    else await this.createCartTips(data)
    return settings
  }

  async getSizeComparison(): Promise<ComparisonSettings> {
    const [row] = await this.listSizeComparisons({ key: "default" }, { take: 1 })
    return row ? { enabled: row.enabled, minimum_cents: row.minimum_cents } : { enabled: true, minimum_cents: 100 }
  }

  async saveSizeComparison(settings: ComparisonSettings) {
    const [row] = await this.listSizeComparisons({ key: "default" }, { take: 1 })
    const data = { key: "default", ...settings }
    if (row) {
      await this.updateSizeComparisons(data)
      return settings
    }
    try {
      await this.createSizeComparisons(data)
    } catch (error) {
      // Another save created the row between our read and our create (first save by two staff at once):
      // the later save wins, as in the other deals settings. Anything else is a real failure.
      const [created] = await this.listSizeComparisons({ key: "default" }, { take: 1 })
      if (!created) throw error
      await this.updateSizeComparisons(data)
    }
    return settings
  }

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
