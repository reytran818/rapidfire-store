import { createHash } from "node:crypto"
import { MedusaError } from "@medusajs/framework/utils"
import { formatStock, type StockUnit } from "../weight"
import { dbOf, settleItems, warehouseId } from "../settle"
import { ledgerService } from "../module"
import type { MovementContext } from "../ledger"
import { rowsOf } from "../ledger-store"
import { loadCatalogIndex } from "./catalog-index"
import { planRestock } from "./match"
import type { AppliedChange } from "./rollback"
import type { RestockMode, RestockPlan, RestockRow } from "./types"

type Scope = { resolve<T = unknown>(key: string): T }

export type StoredPreview = { rows: RestockRow[]; plan: RestockPlan }

export function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex")
}

export async function requireWarehouse(scope: Scope): Promise<string> {
  const id = await warehouseId(dbOf(scope))
  if (!id) throw new MedusaError(MedusaError.Types.NOT_FOUND, 'The stock location "Rapidfire Warehouse" does not exist.')
  return id
}

/** Matches the parsed rows against live stock and stores the preview. Writes nothing to stock. */
export async function createPreview(
  scope: Scope,
  input: { file_name: string; file_type: "csv" | "xlsx"; sha256: string; rows: RestockRow[]; mode: RestockMode; actor_id: string | null }
) {
  const locationId = await requireWarehouse(scope)
  const index = await loadCatalogIndex(dbOf(scope), locationId)
  const plan = planRestock(input.rows, index, input.mode)
  const saved = await ledgerService(scope).createStockImports({
    file_name: input.file_name.slice(0, 200),
    file_type: input.file_type,
    mode: input.mode,
    location_id: locationId,
    status: "previewed",
    content_sha256: input.sha256,
    preview: { rows: input.rows, plan } satisfies StoredPreview,
    summary: { ...plan.counts, mode: input.mode },
    created_by: input.actor_id,
  })
  return { import: saved, plan }
}

/** The same file uploaded again after it was applied (a double upload is probably a mistake). */
export async function previousApplyOf(scope: Scope, sha: string) {
  const [row] = await ledgerService(scope).listStockImports(
    { content_sha256: sha, status: "applied" },
    { take: 1, order: { created_at: "DESC" } }
  )
  return row ?? null
}


export type ApplyPlan = {
  import_id: string
  location_id: string
  changes: AppliedChange[]
  skipped: Array<{ row: number; reason: string }>
  /** Rows whose live stock differs from what the preview showed (a "set" row then overwrites that difference). */
  warnings: ApplyWarning[]
}

/**
 * Re-validates the stored rows against live stock and returns what to write for
 * the kept rows. The browser's preview is never trusted: before/after come from
 * stock as it is now.
 */
export async function planApply(scope: Scope, importId: string, keepRows: number[]): Promise<ApplyPlan> {
  const service = ledgerService(scope)
  const record = await service.retrieveStockImport(importId).catch(() => null)
  if (!record) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Import not found.")
  const stored = record.preview as StoredPreview
  const keep = new Set(keepRows)
  const index = await loadCatalogIndex(dbOf(scope), record.location_id)
  // Plan with ONLY the kept rows so a dropped row cannot change a kept item's result.
  const kept = stored.rows.filter((r) => keep.has(r.row))
  const plan = planRestock(kept, index, record.mode as RestockMode)
  const previewRows = new Map((stored.plan?.rows ?? []).map((r) => [r.row, r]))
  for (const row of plan.rows) {
    const previous = previewRows.get(row.row)
    if (row.status !== "error" && (!previous || previous.inventory_item_id !== row.inventory_item_id || (previous.stock_unit ?? null) !== (row.stock_unit ?? null))) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "The inventory item or stock unit changed since the preview. Upload again before applying.")
    }
  }
  const skipped: ApplyPlan["skipped"] = []
  for (const r of stored.rows) {
    if (!keep.has(r.row)) skipped.push({ row: r.row, reason: "Not selected." })
  }
  for (const m of plan.rows) {
    if (m.status === "error") skipped.push({ row: m.row, reason: m.errors[0] ?? "Error." })
    if (m.status === "unchanged") skipped.push({ row: m.row, reason: "No change." })
  }
  // "Add" rows keep a sale made since the preview (they add to live stock); a "set" row writes the exact count the
  // file says, so a change since the preview is overwritten: say so.
  const warnings = setRowWarnings(stored.plan?.rows ?? [], plan.rows)
  const changes: AppliedChange[] = plan.items.map((i) => ({
    cost: i.cost ?? null,
    inventory_item_id: i.inventory_item_id,
    stock_unit: i.stock_unit,
    removal_reason: i.removal_reason,
    note: i.note,
    location_id: record.location_id,
    sku: i.sku,
    label: i.label,
    rows: i.rows,
    before: i.before,
    after: i.after,
    delta: i.delta,
  }))
  return { import_id: importId, location_id: record.location_id, changes, skipped, warnings }
}

/** Marks the import applied exactly once (atomic compare-and-set). Throws when it was not "previewed". */
export async function claimImport(scope: Scope, importId: string, actorId: string | null): Promise<void> {
  const result = rowsOf(
    await dbOf(scope).raw(
      `update stock_import set status = 'applied', applied_by = ?, applied_at = now(), updated_at = now()
        where id = ? and status = 'previewed' and deleted_at is null returning id`,
      [actorId, importId]
    )
  )
  if (result.length === 0) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This import was already applied, undone, or does not exist.")
  }
}

export async function releaseImport(scope: Scope, importId: string): Promise<void> {
  await dbOf(scope).raw(
    `update stock_import set status = 'previewed', applied_by = null, applied_at = null, applied = null, updated_at = now()
      where id = ? and status = 'applied'`,
    [importId]
  )
}

/** Brings the ledger up to date before a write, so the write's own row starts from the true level. */
export async function flushLedger(scope: Scope, itemIds: string[], context: MovementContext = {}) {
  await settleItems(scope, itemIds, { source: "tool", note: "Recorded before a restock write.", ...context })
}

export type PrepareDeps = {
  plan: typeof planApply
  status: (scope: Scope, importId: string) => Promise<string | null>
  flush: typeof flushLedger
  claim: typeof claimImport
}

const defaultStatus = async (scope: Scope, importId: string): Promise<string | null> =>
  (await ledgerService(scope).retrieveStockImport(importId).catch(() => null))?.status ?? null

/**
 * Everything the apply workflow does before it writes stock: re-plan against live stock, refuse an import that is
 * not "previewed", bring the ledger up to date, and only LAST claim the import. Claiming last means a failure in any
 * earlier step leaves the import "previewed" (a claim made in a step that then throws would never be released, because
 * a workflow step that throws gets no compensation). The claim is the only thing that can fail after it, and it is the
 * last statement.
 */
export async function prepareApply(
  scope: Scope,
  input: { import_id: string; rows: number[]; actor_id: string | null },
  deps: Partial<PrepareDeps> = {}
): Promise<ApplyPlan> {
  const d: PrepareDeps = { plan: planApply, status: defaultStatus, flush: flushLedger, claim: claimImport, ...deps }
  const plan = await d.plan(scope, input.import_id, input.rows)
  if ((await d.status(scope, input.import_id)) !== "previewed") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This import was already applied, undone, or does not exist.")
  }
  if (plan.changes.length === 0) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Nothing to apply: no selected row changes stock.")
  }
  await d.flush(scope, plan.changes.map((c) => c.inventory_item_id))
  await d.claim(scope, input.import_id, input.actor_id)
  return plan
}

/** Pure: "set" rows whose live stock now differs from the preview's `before`. */
export function setRowWarnings(
  previewRows: Array<{ row: number; before: number | null }>,
  liveRows: Array<{ stock_unit?: StockUnit; row: number; status: string; sku: string | null; before: number | null; after: number | null; input: { mode: string } }>
): ApplyWarning[] {
  const previewBefore = new Map(previewRows.map((r) => [r.row, r.before]))
  return liveRows
    .filter((m) => m.status === "ok" && m.input.mode === "set" && previewBefore.has(m.row) && previewBefore.get(m.row) !== m.before)
    .map((m) => {
      const display = (value: number | null | undefined) => value == null ? "unknown" : formatStock(value, m.stock_unit)
      return {
        row: m.row,
        sku: m.sku,
        message: `Stock changed since the preview (${display(previewBefore.get(m.row))} then, ${display(m.before)} now). The exact count ${display(m.after)} was written over it.`,
      }
    })
}

export type ApplyWarning = { row: number; sku: string | null; message: string }
