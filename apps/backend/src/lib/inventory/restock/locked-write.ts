import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import type { Context, DAL, IInventoryService, ILockingModule } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, MessageAggregator, Modules } from "@medusajs/framework/utils"
import { assertBulkAverageUnmoved, assertWholeRun } from "../../costing/average-guard"
import { LOCK_LEASE_SECONDS } from "../../data-requests/writer-guard"
import { recordReceipts, undoReceipts, type UndoReport } from "../../costing/store"
import { ledgerService } from "../module"
import { dbOf, settleItems } from "../settle"
import { prepareApply, flushLedger, type ApplyPlan } from "./service"
import { planImportRollback } from "./rollback-service"
import type { AppliedChange, RollbackItem } from "./rollback"
import { rowsOf } from "../ledger-store"
import { deliverStockImportEvents, type ImportResultField } from "./event-delivery"

type Scope = { resolve<T = unknown>(key: string): T }
// Medusa 2.21 exposes the module's repository on its service container. Start
// the transaction there so its ORM manager and our Knex ledger share one commit.
type TransactionalInventory = IInventoryService & { __container__: { baseRepository: DAL.RepositoryService } }
type Input = { import_id: string; actor_id: string | null }

// Medusa's per-call EmitEvents decorator must not publish uncommitted changes.
// Keep its messages here and publish them only after the shared commit succeeds.
class AfterCommitEvents extends MessageAggregator {
  count() { return 0 }
}

/**
 * Read the server-owned import to discover lock keys, then re-plan INSIDE those
 * locks. Same inventory keys as Medusa's adjust/reservation workflows. Do not
 * call adjustInventoryLevelsStep inside this lock (it would acquire it again).
 */
export async function withImportItems<T>(scope: Scope, id: string, field: ImportResultField, fn: (scope: Scope, context: Context) => Promise<T>): Promise<T> {
  const record = await ledgerService(scope).retrieveStockImport(id)
  const preview = record.preview as { plan?: { items?: Array<{ inventory_item_id: string }>; rows?: Array<{ inventory_item_id: string | null }> } }
  const applied = record.applied as { changes?: AppliedChange[] } | null
  const keys = [...new Set([...(preview.plan?.items ?? []), ...(preview.plan?.rows ?? []), ...(applied?.changes ?? [])].map((c) => c.inventory_item_id).filter((id): id is string => !!id))].sort()
  const locking = scope.resolve<ILockingModule>(Modules.LOCKING)
  const inventory = scope.resolve<TransactionalInventory>(Modules.INVENTORY)
  const result = await locking.execute([`stock-import-${id}`, ...keys], async () => {
    const events = new AfterCommitEvents()
    const result = await inventory.__container__.baseRepository.transaction<SqlEntityManager>(async (manager) => {
      const trx = manager.getTransactionContext()
      if (!trx) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "The inventory transaction is missing its database connection.")
      // Keep event/reconcile writers out until the known reason and its stock
      // change have been recorded. Nested ledger transactions use savepoints.
      for (const key of keys) await trx.raw("select pg_advisory_xact_lock(hashtext(?))", [`invmov:${key}:${record.location_id}`])
      const scoped: Scope = { resolve: <T>(key: string) => key === ContainerRegistrationKeys.PG_CONNECTION ? trx as T : scope.resolve<T>(key) }
      const value = await fn(scoped, { transactionManager: manager, messageAggregator: events })
      const messages = Object.values(events.getMessages()).flat()
      if (messages.length) {
        await trx.raw(`update stock_import set ${field} = ${field} || jsonb_build_object('event_delivery', ?::jsonb) where id = ?`, [JSON.stringify({ pending: true, messages }), id])
      }
      return value
    })
    events.clearMessages()
    return result
  }, { timeout: 10, expire: LOCK_LEASE_SECONDS })
  // Failure here cannot undo the committed stock operation. The minute job
  // retries durable pending messages independently, including after a crash.
  await deliverStockImportEvents(scope, id).catch(() => undefined)
  return result
}

async function savedResult<T>(scope: Scope, id: string, field: ImportResultField): Promise<T | undefined> {
  const [record] = rowsOf(await dbOf(scope).raw("select status, applied, rollback from stock_import where id = ? and deleted_at is null", [id]))
  const expected = field === "applied" ? "applied" : "rolled_back"
  if (record?.status !== expected) return undefined
  const stored = record[field]
  if (stored?.result) return stored.result
  // Older commits already saved the authoritative changes/outcome. Rebuild
  // their response without claiming or adjusting the import a second time.
  if (field === "applied" && Array.isArray(stored?.changes) && typeof stored.ledger_rows === "number") {
    return resultOfApply({ import_id: id, changes: stored.changes, skipped: stored.skipped ?? [], warnings: stored.warnings ?? [] }, stored.ledger_rows) as T
  }
  if (field === "rollback" && Array.isArray(stored?.items) && typeof stored.restored === "number") {
    const items = stored.items as RollbackItem[]
    return { import_id: id, restored: stored.restored, conflicts: items.filter((i) => i.kind === "conflict"), items } as T
  }
  return undefined
}

function resultOfApply(plan: Pick<ApplyPlan, "import_id" | "changes" | "skipped" | "warnings">, written: number) {
  return { import_id: plan.import_id, applied: plan.changes.length, units_added: plan.changes.filter((c) => c.delta > 0).reduce((s, c) => s + c.delta, 0), units_removed: plan.changes.filter((c) => c.delta < 0).reduce((s, c) => s - c.delta, 0), skipped: plan.skipped, warnings: plan.warnings, ledger_rows: written, changes: plan.changes }
}

type RollbackResult = { import_id: string; restored: number; conflicts: RollbackItem[]; items: RollbackItem[]; cost?: UndoReport }

async function adjust(scope: Scope, changes: Array<{ inventory_item_id: string; location_id: string; delta: number }>, context: Context) {
  if (!changes.length) return
  const inventory = scope.resolve<IInventoryService>(Modules.INVENTORY)
  for (const change of changes) {
    await inventory.adjustInventory(change.inventory_item_id, change.location_id, change.delta, context)
  }
  // A shared ORM transaction defers persistence. The SQL ledger must see the
  // new levels before it records them, while the transaction is still open.
  await (context.transactionManager as SqlEntityManager).flush()
}

async function recordChanges(scope: Scope, changes: AppliedChange[], input: Input, undo = false) {
  let written = 0
  for (const change of changes) {
    written += (await settleItems(scope, [change.inventory_item_id], {
      source: "tool",
      reason: undo ? "restock_rollback" : change.removal_reason === "converted_to_product" ? "converted_to_product" : change.removal_reason ? "stock_removed" : "restock_import",
      actor_id: input.actor_id,
      import_id: input.import_id,
      note: change.note,
      metadata: { stock_unit: change.stock_unit ?? null, removal_reason: change.removal_reason ?? null },
    })).length
  }
  return written
}

export async function applyLockedImport(scope: Scope, input: Input & { rows: number[] }) {
  return withImportItems(scope, input.import_id, "applied", async (scope, context) => {
    const saved = await savedResult<ReturnType<typeof resultOfApply>>(scope, input.import_id, "applied")
    if (saved) return saved
    // A Make units run was priced from the bulk's average cost: it must still hold now that the locks are held.
    const makesUnits = await assertBulkAverageUnmoved(dbOf(scope), input.import_id)
    const plan = await prepareApply(scope, input)
    if (makesUnits) assertWholeRun(plan.skipped)
    await adjust(scope, plan.changes, context)
    const written = await recordChanges(scope, plan.changes, input)
    // Cost of what arrived (staff only), in the same transaction as the stock write: both commit or neither does.
    await recordReceipts(dbOf(scope), { import_id: input.import_id, changes: plan.changes, actor_id: input.actor_id })
    const result = resultOfApply(plan, written)
    await dbOf(scope).raw("update stock_import set applied = ?::jsonb, updated_at = clock_timestamp() where id = ?", [JSON.stringify({ changes: plan.changes, skipped: plan.skipped, warnings: plan.warnings, ledger_rows: written, result }), input.import_id])
    return result
  })
}

export async function rollbackLockedImport(scope: Scope, input: Input) {
  return withImportItems(scope, input.import_id, "rollback", async (scope, context) => {
    const saved = await savedResult<RollbackResult>(scope, input.import_id, "rollback")
    if (saved) return saved
    const record = await ledgerService(scope).retrieveStockImport(input.import_id)
    const affected = (record.applied?.changes ?? []) as AppliedChange[]
    // Undo did not observe the physical adjustment. Action confirmation and
    // reservation timing cannot prove it happened after the import's boundary.
    // Persist unknown deltas as conflicts, never as inferred order movements.
    await flushLedger(scope, [...new Set(affected.map((change) => change.inventory_item_id))], {
      reason: "unattributed",
      note: "Found during restock undo; the physical adjustment was not attributed before undo.",
    })
    const { changes, items } = await planImportRollback(scope, input.import_id)
    const restores = items.filter((i) => i.kind === "restore")
    const adjustments = restores.map((i) => ({ inventory_item_id: i.inventory_item_id, location_id: i.location_id, delta: i.adjustment }))
    await adjust(scope, adjustments, context)
    await recordChanges(scope, changes.filter((c) => restores.some((i) => i.inventory_item_id === c.inventory_item_id)), input, true)
    // Undoing a receipt also undoes its cost effect (while it is still the newest effect on the average).
    const cost = await undoReceipts(dbOf(scope), { import_id: input.import_id, item_ids: restores.map((i) => i.inventory_item_id), actor_id: input.actor_id })
    const conflicts = items.filter((i) => i.kind === "conflict")
    const result: RollbackResult = { import_id: input.import_id, restored: restores.length, conflicts, items, ...(cost.undone > 0 || cost.kept.length > 0 ? { cost } : {}) }
    const finished = restores.length > 0 || conflicts.length === 0
    await dbOf(scope).raw(`update stock_import set rollback = ?::jsonb, updated_at = clock_timestamp()
      ${finished ? ", status = 'rolled_back', rolled_back_by = ?, rolled_back_at = clock_timestamp()" : ""} where id = ?`,
    [JSON.stringify({ restored: restores.length, conflicts: conflicts.length, items, result }), ...(finished ? [input.actor_id] : []), input.import_id])
    return result
  })
}
