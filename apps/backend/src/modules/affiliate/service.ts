import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import type { Context } from "@medusajs/framework/types"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import Affiliate from "./models/affiliate"
import AffiliateCartAttribution from "./models/affiliate-cart-attribution"
import AffiliateClickDay from "./models/affiliate-click-day"
import AffiliateCode from "./models/affiliate-code"
import AffiliateLedgerEntry from "./models/affiliate-ledger-entry"
import AffiliatePayout from "./models/affiliate-payout"
import AffiliateReferral from "./models/affiliate-referral"
import AffiliateSetting from "./models/affiliate-setting"

export type AffiliateSettings = {
  key: string
  program_enabled: boolean
  default_rate_percent: number
  attribution_window_days: number
  hold_days: number
  allow_checkout_code: boolean
  accept_applications: boolean
}

export const DEFAULT_SETTINGS: Omit<AffiliateSettings, "key"> = {
  program_enabled: false,
  default_rate_percent: 10,
  attribution_window_days: 30,
  hold_days: 30,
  allow_checkout_code: true,
  accept_applications: false,
}

const CLICK_SQL = `
INSERT INTO affiliate_click_day (id, code_id, affiliate_id, day, count, created_at, updated_at)
VALUES (?, ?, ?, ?, 1, now(), now())
ON CONFLICT (code_id, day) WHERE deleted_at IS NULL
DO UPDATE SET count = affiliate_click_day.count + 1, updated_at = now()
RETURNING count
`

class AffiliateModuleService extends MedusaService({
  Affiliate,
  AffiliateCode,
  AffiliateCartAttribution,
  AffiliateClickDay,
  AffiliateReferral,
  AffiliateLedgerEntry,
  AffiliatePayout,
  AffiliateSetting,
}) {
  /** All financial mutations for an affiliate share this database lock, across processes. */
  @InjectManager()
  async withFinancialTransaction<T>(
    affiliateId: string,
    run: (context: Context<SqlEntityManager>) => Promise<T>,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<T> {
    return this.withFinancialTransaction_(affiliateId, run, sharedContext)
  }

  @InjectTransactionManager()
  protected async withFinancialTransaction_<T>(
    affiliateId: string,
    run: (context: Context<SqlEntityManager>) => Promise<T>,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<T> {
    const manager = sharedContext.transactionManager as SqlEntityManager
    await manager.execute("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [`affiliate-money:${affiliateId}`])
    return run(sharedContext)
  }

  /** The program settings; defaults when staff never saved any. */
  async getSettings(sharedContext: Context<SqlEntityManager> = {}): Promise<AffiliateSettings> {
    const [row] = await this.listAffiliateSettings({ key: "default" }, { take: 1 }, sharedContext)
    return { ...DEFAULT_SETTINGS, ...(row ?? {}), key: "default" } as AffiliateSettings
  }

  /** Create or update the single settings row (the key is the primary key, so two saves cannot make two rows). */
  async saveSettings(patch: Partial<Omit<AffiliateSettings, "key">>): Promise<AffiliateSettings> {
    const [row] = await this.listAffiliateSettings({ key: "default" }, { take: 1 })
    if (row) {
      await this.updateAffiliateSettings({ key: "default", ...patch })
    } else {
      await this.createAffiliateSettings({ ...DEFAULT_SETTINGS, ...patch, key: "default" })
    }
    return this.getSettings()
  }

  /** Adds one to the landing count of a code for a day (UTC date, YYYY-MM-DD). Atomic upsert. */
  @InjectManager()
  async recordClick(
    input: { code_id: string; affiliate_id: string; day: string },
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<number> {
    const manager = sharedContext.manager as SqlEntityManager
    const rows = (await manager.execute(CLICK_SQL, [
      generateEntityId(undefined, "affclk"),
      input.code_id,
      input.affiliate_id,
      input.day,
    ])) as Array<{ count: number }>
    return Number(rows[0]?.count ?? 0)
  }
}

export default AffiliateModuleService
