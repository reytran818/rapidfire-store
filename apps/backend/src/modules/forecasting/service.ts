import type { Context } from "@medusajs/framework/types"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import { InjectManager, InjectTransactionManager, MedusaContext, MedusaService } from "@medusajs/framework/utils"
import ForecastBrief from "./models/forecast-brief"
import ForecastItemRow from "./models/forecast-item"
import ForecastRun from "./models/forecast-run"
import ForecastSetting from "./models/forecast-setting"
import ForecastStockDay from "./models/forecast-stock-day"
import SearchDemand from "./models/search-demand"

type Row = Record<string, unknown> & { id: string }

// Storage only. The forecasting rules live in src/lib/forecasting (pure and
// unit tested); src/lib/forecasting/store.ts is the only code that talks to
// this service.
class ForecastingModuleService extends MedusaService({
  ForecastSetting,
  ForecastRun,
  ForecastItemRow,
  ForecastStockDay,
  ForecastBrief,
  SearchDemand,
}) {
  // JSON columns deep-merge on update (a removed key would survive, arrays merge
  // by index), so settings and briefs are REPLACED. Doing that as delete +
  // create in one transaction, serialised per key by an advisory lock, means a
  // reader never sees the row missing and a failure rolls everything back.

  /** Atomically replaces the settings row of `scope`. `build` gets the current row (or null) and returns the new data. */
  @InjectManager()
  async replaceForecastSetting(
    scope: string,
    build: (current: Row | null) => unknown,
    updatedBy: string | null,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<unknown> {
    return await this.replaceForecastSetting_(scope, build, updatedBy, sharedContext)
  }

  @InjectTransactionManager()
  protected async replaceForecastSetting_(
    scope: string,
    build: (current: Row | null) => unknown,
    updatedBy: string | null,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<unknown> {
    const manager = sharedContext.transactionManager as SqlEntityManager
    await manager.execute("select pg_advisory_xact_lock(hashtext(?))", [`forecast_setting:${scope}`])
    const [row] = (await this.listForecastSettings({ scope }, { take: 1 }, sharedContext)) as unknown as Row[]
    const data = build(row ?? null)
    if (row) await this.deleteForecastSettings([row.id], sharedContext)
    await this.createForecastSettings({ scope, data, updated_by: updatedBy } as never, sharedContext)
    return data
  }

  /** Atomically replaces the brief of `weekKey`. `build` gets the current row (or null) and returns the new row's fields. */
  @InjectManager()
  async replaceForecastBrief(
    weekKey: string,
    build: (current: Row | null) => Record<string, unknown>,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<unknown> {
    return await this.replaceForecastBrief_(weekKey, build, sharedContext)
  }

  @InjectTransactionManager()
  protected async replaceForecastBrief_(
    weekKey: string,
    build: (current: Row | null) => Record<string, unknown>,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<unknown> {
    const manager = sharedContext.transactionManager as SqlEntityManager
    await manager.execute("select pg_advisory_xact_lock(hashtext(?))", [`forecast_brief:${weekKey}`])
    const [row] = (await this.listForecastBriefs({ week_key: weekKey }, { take: 1 }, sharedContext)) as unknown as Row[]
    const data = build(row ?? null)
    if (row) await this.deleteForecastBriefs([row.id], sharedContext)
    return await this.createForecastBriefs({ ...data, week_key: weekKey } as never, sharedContext)
  }
}

export default ForecastingModuleService
