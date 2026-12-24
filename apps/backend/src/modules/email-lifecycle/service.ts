import { MedusaService } from "@medusajs/framework/utils"
import {
  DEFAULT_LIFECYCLE_SETTINGS,
  type LifecycleSettings,
  type SettingsPatch,
} from "../../lib/lifecycle/settings"
import AbandonedCart from "./models/abandoned-cart"
import EmailPreference from "./models/email-preference"
import EmailSuppression from "./models/email-suppression"
import LifecycleSetting from "./models/lifecycle-setting"
import StockAlert from "./models/stock-alert"

class EmailLifecycleModuleService extends MedusaService({
  EmailPreference,
  EmailSuppression,
  AbandonedCart,
  LifecycleSetting,
  StockAlert,
}) {
  /** The settings; defaults when staff never saved any. */
  async getSettings(): Promise<LifecycleSettings> {
    const [row] = await this.listLifecycleSettings({ key: "default" }, { take: 1 })
    return { ...DEFAULT_LIFECYCLE_SETTINGS, ...(row ?? {}), key: "default" } as LifecycleSettings
  }

  /**
   * Creates or updates the single settings row (the key is the primary key, so two saves cannot make two
   * rows). Switching the abandoned-cart reminders from off to on stamps abandoned_enabled_at.
   */
  async saveSettings(patch: SettingsPatch): Promise<LifecycleSettings> {
    const current = await this.getSettings()
    const next: Record<string, unknown> = { ...patch }
    if (patch.abandoned_enabled === true && !current.abandoned_enabled) {
      next.abandoned_enabled_at = new Date()
    }
    const [row] = await this.listLifecycleSettings({ key: "default" }, { take: 1 })
    if (row) {
      await this.updateLifecycleSettings({ key: "default", ...next } as never)
    } else {
      try {
        await this.createLifecycleSettings({ ...DEFAULT_LIFECYCLE_SETTINGS, ...next, key: "default" } as never)
      } catch (error) {
        // A checkpoint initializer and a staff save can both observe the missing singleton.
        // Retry only the losing patch, never the defaults that could overwrite the winner.
        const failure = error as { code?: string; type?: string; message?: string; cause?: { code?: string } } | null
        const duplicate = failure?.code === "23505" || failure?.cause?.code === "23505" ||
          failure?.type === "duplicate_error" || /duplicate key value|unique constraint|already exists/i.test(failure?.message ?? "")
        if (!duplicate) {
          throw error
        }
        await this.updateLifecycleSettings({ key: "default", ...next } as never)
      }
    }
    return this.getSettings()
  }
}

export default EmailLifecycleModuleService
