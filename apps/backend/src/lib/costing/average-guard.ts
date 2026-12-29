// Medusa replaces the text of a CONFLICT, so these refusals are NOT_ALLOWED: staff must read why nothing was changed.
import { MedusaError } from "@medusajs/framework/utils"
import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { loadAverages } from "./store"

export type BulkExpectation = { item_id: string; value_micro: number; units: number } | { item_id: string; none: true }

/** Pure: true when the bulk item's average cost changed between two reads. */
export function averageMoved(before: { value_micro: number; units: number } | null, after: { value_micro: number; units: number } | null): boolean {
  if (!before || !after) return before !== after
  return before.value_micro !== after.value_micro || before.units !== after.units
}

export function expectationOf(itemId: string, average: { value_micro: number; units: number } | null): BulkExpectation {
  return average ? { item_id: itemId, value_micro: average.value_micro, units: average.units } : { item_id: itemId, none: true }
}

/** Pure: whether the average read now still matches what the Make units price was computed from. */
export function expectationHolds(expected: BulkExpectation, now: { value_micro: number; units: number } | null): boolean {
  const before = "none" in expected ? null : { value_micro: expected.value_micro, units: expected.units }
  return !averageMoved(before, now)
}

/**
 * Called INSIDE the stock locks of the apply (same transaction as the stock write). If this import belongs to a Make
 * units run, the bulk average the price was computed from must still be the current one; else nothing is written
 * (the throw rolls the whole apply back) and the staff member is told to try again. Imports that are not Make units
 * runs pass untouched. Returns whether the import is a Make units run.
 */
export async function assertBulkAverageUnmoved(db: KnexLike, importId: string): Promise<boolean> {
  const [run] = rowsOf(await db.raw(`select parts -> 'expect_bulk' as expect_bulk, deleted_at from cost_production where parts ->> 'import_id' = ? and status = 'made' order by deleted_at nulls first limit 1`, [importId]))
  // A hidden run means the Make units attempt was refused or failed: its import must never be applied from Restock.
  if (run?.deleted_at) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This Make units run was refused or failed, so its stock change must not be applied. Make the units again.")
  const expected = run?.expect_bulk as BulkExpectation | null | undefined
  if (!expected) return !!run
  const now = (await loadAverages(db, [expected.item_id], true)).get(expected.item_id) ?? null
  if (!expectationHolds(expected, now)) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "The cost of the bulk changed while these units were being made (a receipt was just recorded). Nothing was changed; make them again to price them from the new cost.")
  }
  return true
}

/**
 * Pure: a Make units run takes the bulk AND adds the units, or does nothing. The stock is planned again inside the locks,
 * and by then the bulk can be sold: the row that takes it would be skipped, and the other would add units from nothing.
 */
export function assertWholeRun(skipped: ReadonlyArray<{ reason: string }>): void {
  if (skipped.length) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, `Nothing was changed, because the bulk and the finished units must be booked together. ${skipped[0].reason}`)
  }
}
