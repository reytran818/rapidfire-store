import { createHash, randomUUID } from "node:crypto"
import type { ILockingModule } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { applyStockImportWorkflow, rollbackStockImportWorkflow } from "../../workflows/inventory-ops/stock-import"
import { rowsOf } from "../inventory/ledger-store"
import { createPreview } from "../inventory/restock/service"
import type { RestockRow } from "../inventory/restock/types"
import { dbOf } from "../inventory/settle"
import { LOCK_LEASE_SECONDS } from "../data-requests/writer-guard"
import { averageMoved, expectationOf } from "./average-guard"
import { loadAverages, bn, newId } from "./store"

export { averageMoved }
import { loadMaterials } from "./snapshot"
import { microToCents } from "./micro"
import { makeUnitsCost, type MaterialLine } from "./unit-cost"

type Scope = { resolve<T = unknown>(key: string): T }

export type MakeUnitsInput = {
  /** The same id again is the same run (a lost answer, a second click), never a second one. */
  request_id?: string | null
  pool_inventory_item_id: string
  bulk_inventory_item_id: string
  quantity: number
  bulk_grams_per_unit: number
  materials: Array<{ material_id: string; quantity: number }>
  labour_micro: number | null
  note?: string | null
  actor_id: string | null
}

/** Pure: the two restock rows a Make units run is. Row 2 takes the bulk grams out, row 3 adds the finished units WITH their exact cost. */
export function makeUnitsRows(input: { bulk_sku: string; pool_sku: string; quantity: number; bulk_grams_per_unit: number; total_micro: number; supplier: string | null; note?: string | null }): RestockRow[] {
  const grams = input.bulk_grams_per_unit * input.quantity
  const note = (input.note?.trim() ? `${input.note.trim()} - ` : "") + `Made ${input.quantity} units of ${input.pool_sku}`
  return [
    { row: 2, sku: input.bulk_sku, handle: null, size: null, quantity: grams, quantity_text: String(grams), unit: "g", removal_reason: "converted_to_product", server_built: true, note: note.slice(0, 500), mode: "remove", errors: [] },
    { row: 3, sku: input.pool_sku, handle: null, size: null, quantity: input.quantity, quantity_text: String(input.quantity), unit: null, note: note.slice(0, 500), mode: "add", server_built: true, cost_total_micro: input.total_micro, supplier: input.supplier, errors: [] },
  ]
}

/**
 * "Make units": for products sold from their own pack pool but made in house from a bulk weight pool. Takes
 * grams x quantity out of the bulk pool (ledger reason converted_to_product) and adds the units to the pack pool with
 * the bulk cost + packaging materials + labour carried into that pool's average cost. It is a two-row restock import,
 * so locking, ledger rows, events and undo are exactly those of Restock by file. Refused when the bulk lacks the grams.
 */
export async function makeUnits(scope: Scope, input: MakeUnitsInput): Promise<MadeUnits> {
  const { request_id } = input
  if (!request_id) return makeUnitsOnce(scope, input, null)
  const parts = [input.pool_inventory_item_id, input.bulk_inventory_item_id, input.quantity, input.bulk_grams_per_unit, input.materials.map((m) => [m.material_id, m.quantity]), input.labour_micro, input.note ?? null]
  const request = { id: request_id, content: createHash("sha256").update(JSON.stringify(parts)).digest("hex") }
  return scope.resolve<ILockingModule>(Modules.LOCKING).execute(`make-units-${request_id}`, async () => {
    const made = await runOfRequest(dbOf(scope), request)
    return made ?? makeUnitsOnce(scope, input, request)
  }, { timeout: 15, expire: LOCK_LEASE_SECONDS })
}

type RunRequest = { id: string; content: string }
export type MadeUnits = { production_id: string; import_id: string; quantity: number; total_cents: number; per_unit_cents: number; repeated?: boolean }

/** What an earlier try of this request did: its run, or null when it certainly moved no stock. */
async function runOfRequest(db: ReturnType<typeof dbOf>, request: RunRequest): Promise<MadeUnits | null> {
  const [run] = rowsOf(await db.raw(
    `select p.id, p.quantity, p.total_micro::text as total_micro, p.status, p.parts, i.status as import_status
       from cost_production p left join stock_import i on i.id = p.parts ->> 'import_id' and i.deleted_at is null
      where p.parts -> 'request' ->> 'id' = ? and p.deleted_at is null order by p.created_at desc limit 1`, [request.id]))
  if (!run) return null
  if (run.parts.request.content !== request.content) throw new MedusaError(MedusaError.Types.INVALID_DATA, "These numbers were changed after the units were sent. Check the Make units runs, then start again.")
  if (run.import_status === "previewed") {
    // That try stopped before the stock moved. Hide it, so that only the new one can be applied. The run goes first: the
    // import of a hidden run is refused, so a stop in between leaves nothing that could be applied or that blocks this id.
    await hideRun(db, run.id)
    await cancelImport(db, run.parts.import_id)
    return null
  }
  if (run.import_status !== "applied" || run.status !== "made") throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "These units were already made and undone, or their state cannot be read. Check the Make units runs, then start again.")
  return { ...madeUnits(run.id, run.parts.import_id, Number(run.quantity), Number(run.total_micro)), repeated: true }
}

const madeUnits = (production_id: string, import_id: string, quantity: number, micro: number): MadeUnits =>
  ({ production_id, import_id, quantity, total_cents: microToCents(micro), per_unit_cents: microToCents(Math.round(micro / quantity)) })

const hideRun = (db: ReturnType<typeof dbOf>, id: string) => db.raw(`update cost_production set deleted_at = now(), updated_at = now() where id = ?`, [id])

async function makeUnitsOnce(scope: Scope, input: MakeUnitsInput, request: RunRequest | null): Promise<MadeUnits> {
  const db = dbOf(scope)
  const items = rowsOf(await db.raw(`select id, sku, metadata ->> 'stock_unit' as stock_unit from inventory_item where id = any(?::text[]) and deleted_at is null`, [`{"${input.bulk_inventory_item_id}","${input.pool_inventory_item_id}"}`]))
  const bulk = items.find((i) => i.id === input.bulk_inventory_item_id)
  const pool = items.find((i) => i.id === input.pool_inventory_item_id)
  if (!bulk || bulk.stock_unit !== "half_gram" || !bulk.sku) throw new MedusaError(MedusaError.Types.INVALID_DATA, "The bulk item must be a flower pool counted by weight, with a SKU.")
  if (!pool || pool.stock_unit === "half_gram" || !pool.sku) throw new MedusaError(MedusaError.Types.INVALID_DATA, "The finished units go into a pack pool (not a weight pool) with a SKU.")
  if (bulk.id === pool.id) throw new MedusaError(MedusaError.Types.INVALID_DATA, "The bulk and the finished units must be different stock items.")

  const known = await loadMaterials(db)
  const lines: MaterialLine[] = input.materials.map((m) => {
    const material = known.get(m.material_id)
    return { material_id: m.material_id, name: material?.name ?? "A removed material", quantity: m.quantity, unit_micro: material && material.active ? material.unit_micro : null }
  })
  const averages = await loadAverages(db, [bulk.id])
  const cost = makeUnitsCost({ bulk_average: averages.get(bulk.id) ?? null, bulk_half_grams_per_unit: Math.round(input.bulk_grams_per_unit * 2), quantity: input.quantity, materials: lines, labour_micro: input.labour_micro })
  if ("error" in cost) throw new MedusaError(MedusaError.Types.INVALID_DATA, cost.error)

  const rows = makeUnitsRows({ bulk_sku: bulk.sku, pool_sku: pool.sku, quantity: input.quantity, bulk_grams_per_unit: input.bulk_grams_per_unit, total_micro: cost.total_micro, supplier: averages.get(bulk.id)?.last_supplier ?? null, note: input.note })
  const { import: record, plan } = await createPreview(scope, {
    file_name: "Make units",
    file_type: "csv",
    sha256: createHash("sha256").update(randomUUID()).digest("hex"),
    rows,
    mode: "add",
    actor_id: input.actor_id,
  })
  const problem = plan.rows.find((r) => r.status === "error")
  if (problem) {
    await cancelImport(db, record.id)
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, problem.errors[0] ?? "These units cannot be made.")
  }
  // The run row is written FIRST (it carries the import id), so stock can never move without a run to undo. If the
  // apply fails the row is removed again; a row whose import never applied is hidden from the list (see listRuns).
  const productionId = newId("costpr")
  try {
    await db.raw(
    `insert into cost_production (id, bulk_inventory_item_id, pool_inventory_item_id, quantity, bulk_half_grams, total_micro, raw_total_micro, parts, status, actor_id)
     values (?, ?, ?, ?, ?, ?::numeric, ?::jsonb, ?::jsonb, 'made', ?)`,
    [productionId, bulk.id, pool.id, input.quantity, Math.round(input.bulk_grams_per_unit * 2) * input.quantity, String(cost.total_micro), bn(cost.total_micro), JSON.stringify({ ...cost.parts, import_id: record.id, ...(request ? { request } : {}), expect_bulk: expectationOf(bulk.id, averages.get(bulk.id) ?? null) }), input.actor_id]
    )
  } catch (error) {
    await cancelImport(db, record.id)
    throw error
  }
  try {
    await applyStockImportWorkflow(scope as never).run({ input: { import_id: record.id, rows: [2, 3], actor_id: input.actor_id } })
  } catch (error) {
    // Hide the run only when the stock certainly did not move (the import is still "previewed"). If it was applied, or
    // its state cannot be read, the run stays so it can be undone, and the error is surfaced.
    const status = await importStatus(db, record.id)
    if (shouldHideRun(status)) {
      await hideRun(db, productionId)
      // The import must not stay applicable from Restock by file: cancel it with the run.
      await cancelImport(db, record.id)
    }
    else throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `The units may have been made but the run did not finish (${error instanceof Error ? error.message : "unknown error"}). Check Stock history and the Make units runs; undo the run if the stock is wrong.`)
    throw error
  }
  // The bulk average the price was computed from is re-checked INSIDE the apply's stock locks (assertBulkAverageUnmoved),
  // so a receipt landing in between refuses the run instead of pricing it wrongly.
  return madeUnits(productionId, record.id, input.quantity, cost.total_micro)
}

/** Soft-deletes a still-previewed import so Restock cannot apply it (claimImport requires deleted_at is null). */
async function cancelImport(db: ReturnType<typeof dbOf>, importId: string) {
  await db.raw(`update stock_import set deleted_at = now(), updated_at = now() where id = ? and status = 'previewed'`, [importId])
}

/** Pure: a failed apply hides its run only when the import never applied. */
export function shouldHideRun(importStatus: string | null): boolean {
  return importStatus === "previewed"
}

async function importStatus(db: ReturnType<typeof dbOf>, importId: string): Promise<string | null> {
  try {
    const [row] = rowsOf(await db.raw(`select status from stock_import where id = ? and deleted_at is null`, [importId]))
    return (row?.status as string | undefined) ?? null
  } catch {
    return null
  }
}

/** Undoes a run through the restock rollback (which refuses when stock or the average changed since) and marks it undone. */
export async function undoMakeUnits(scope: Scope, productionId: string, actorId: string | null) {
  const db = dbOf(scope)
  const [run] = rowsOf(await db.raw(`select id, status, parts from cost_production where id = ? and deleted_at is null`, [productionId]))
  if (!run) throw new MedusaError(MedusaError.Types.NOT_FOUND, "That run was not found.")
  if (run.status !== "made") throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "That run was already undone.")
  const importId = run.parts?.import_id as string | undefined
  if (!importId) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "That run has no stock record to undo.")
  const { result } = await rollbackStockImportWorkflow(scope as never).run({ input: { import_id: importId, actor_id: actorId } })
  const r = result as { restored: number; conflicts: Array<{ reason: string }>; items: unknown[] }
  // Undone only when every item was restored (units already sold, or a later receipt, block it and say why).
  if (r.conflicts.length === 0 && r.restored > 0) {
    await db.raw(`update cost_production set status = 'undone', undone_by = ?, undone_at = now(), updated_at = now() where id = ?`, [actorId, productionId])
  }
  return { production_id: productionId, undone: r.conflicts.length === 0 && r.restored > 0, conflicts: r.conflicts.map((c) => c.reason) }
}

export async function listRuns(scope: Scope, limit = 20) {
  const rows = rowsOf(
    await dbOf(scope).raw(
      `select p.id, p.quantity, p.bulk_half_grams, p.total_micro::text as total_micro, p.status, p.created_at, p.undone_at,
              b.sku as bulk_sku, k.sku as pool_sku
         from cost_production p left join inventory_item b on b.id = p.bulk_inventory_item_id left join inventory_item k on k.id = p.pool_inventory_item_id
        where p.deleted_at is null and exists (select 1 from stock_import si where si.id = p.parts ->> 'import_id' and si.status <> 'previewed') order by p.created_at desc limit ?`,
      [limit]
    )
  )
  return rows.map((r) => ({ ...r, total_cents: microToCents(Number(r.total_micro)), total_micro: undefined }))
}
