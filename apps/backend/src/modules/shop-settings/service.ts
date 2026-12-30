import type { Context } from "@medusajs/framework/types"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import { InjectManager, InjectTransactionManager, MedusaContext, MedusaService } from "@medusajs/framework/utils"
import ShopSetting from "./models/shop-setting"
import type { StoredRow } from "../../lib/shop-settings/snapshot"
import { startRefresh, setSnapshot } from "../../lib/shop-settings/snapshot"
import { container } from "@medusajs/framework"

export type SaveOutcome =
  | { ok: true; row: StoredRow }
  | { ok: false; reason: "conflict"; current: StoredRow | null }

const COLUMNS = `key, value, previous, version, changed_at, updated_by`

const toRow = (r: Record<string, unknown>): StoredRow => ({
  key: String(r.key),
  value: r.value,
  previous: r.previous ?? null,
  version: Number(r.version),
  changed_at: new Date(r.changed_at as string).toISOString(),
  updated_by: (r.updated_by as string | null) ?? null,
})

class ShopSettingsModuleService extends MedusaService({ ShopSetting }) {
  // Application start (the loader hook Medusa v2 runs once all modules exist): read the rows and keep them fresh.
  get __hooks() {
    return {
      onApplicationStart: async () => {
        const logger = (() => { try { return container.resolve("logger") as never } catch { return undefined } })()
        const run = startRefresh(() => this.readAll(), logger)
        await run()
      },
    }
  }

  @InjectManager()
  async readAll(@MedusaContext() ctx: Context<SqlEntityManager> = {}): Promise<StoredRow[]> {
    const manager = ctx.manager as SqlEntityManager
    const result = await manager.execute(`select ${COLUMNS} from shop_setting where deleted_at is null`)
    return (result as Array<Record<string, unknown>>).map(toRow)
  }

  /**
   * Compare-and-set. `expectedVersion` is the version the staff member's page read (0 = no row yet). A save made on
   * stale data changes nothing and answers a conflict, so the second of two staff members is told, not overwritten.
   */
  @InjectManager()
  async saveChecked(
    input: { key: string; value: unknown; previous?: unknown; expectedVersion: number; actor: string | null },
    @MedusaContext() ctx: Context<SqlEntityManager> = {}
  ): Promise<SaveOutcome> {
    const out = await this.saveChecked_(input, ctx)
    if (out.ok) await this.refreshSnapshot()
    return out
  }

  @InjectTransactionManager()
  protected async saveChecked_(
    input: { key: string; value: unknown; previous?: unknown; expectedVersion: number; actor: string | null },
    @MedusaContext() ctx: Context<SqlEntityManager> = {}
  ): Promise<SaveOutcome> {
    const manager = ctx.transactionManager as SqlEntityManager
    const json = JSON.stringify(input.value)
    let result: Array<Record<string, unknown>>
    if (input.expectedVersion === 0) {
      result = (await manager.execute(
        `insert into shop_setting (key, value, previous, version, changed_at, updated_by)
         values (?, ?::jsonb, ?::jsonb, 1, now(), ?)
         on conflict (key) do update set value = excluded.value, previous = excluded.previous, version = 1, changed_at = now(),
           updated_by = excluded.updated_by, updated_at = now(), deleted_at = null
           where shop_setting.deleted_at is not null
         returning ${COLUMNS}`,
        [input.key, json, input.previous === undefined ? null : JSON.stringify(input.previous), input.actor]
      )) as never
    } else {
      result = (await manager.execute(
        `update shop_setting set previous = coalesce(?::jsonb, value), value = ?::jsonb, version = version + 1, changed_at = now(),
           updated_by = ?, updated_at = now()
         where key = ? and version = ? and deleted_at is null
         returning ${COLUMNS}`,
        [input.previous === undefined ? null : JSON.stringify(input.previous), json, input.actor, input.key, input.expectedVersion]
      )) as never
    }
    if (result.length) {
      return { ok: true, row: toRow(result[0]) }
    }
    const [current] = (await manager.execute(`select ${COLUMNS} from shop_setting where key = ? and deleted_at is null`, [input.key])) as Array<Record<string, unknown>>
    return { ok: false, reason: "conflict", current: current ? toRow(current) : null }
  }

  /** Back to the server value or default: removes the stored row (version must still match). */
  @InjectManager()
  async resetChecked(
    input: { key: string; expectedVersion: number },
    @MedusaContext() ctx: Context<SqlEntityManager> = {}
  ): Promise<SaveOutcome | { ok: true; row: null }> {
    const out = await this.resetChecked_(input, ctx)
    if (out.ok) await this.refreshSnapshot()
    return out
  }

  @InjectTransactionManager()
  protected async resetChecked_(
    input: { key: string; expectedVersion: number },
    @MedusaContext() ctx: Context<SqlEntityManager> = {}
  ): Promise<SaveOutcome | { ok: true; row: null }> {
    const manager = ctx.transactionManager as SqlEntityManager
    const result = (await manager.execute(
      `delete from shop_setting where key = ? and version = ? returning ${COLUMNS}`,
      [input.key, input.expectedVersion]
    )) as Array<Record<string, unknown>>
    if (result.length) return { ok: true, row: null }
    const [current] = (await manager.execute(`select ${COLUMNS} from shop_setting where key = ? and deleted_at is null`, [input.key])) as Array<Record<string, unknown>>
    return { ok: false, reason: "conflict", current: current ? toRow(current) : null }
  }

  async refreshSnapshot(): Promise<void> {
    setSnapshot(await this.readAll())
  }
}

export default ShopSettingsModuleService
