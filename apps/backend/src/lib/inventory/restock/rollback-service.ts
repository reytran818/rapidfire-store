import { MedusaError } from "@medusajs/framework/utils"
import { ledgerService } from "../module"
import { rowsOf } from "../ledger-store"
import { dbOf, pgArray } from "../settle"
import { HUMAN_STOCK_REASONS } from "../reasons"
import { allOrNothing, type AppliedChange, planRollback, type RollbackBlocker, type RollbackItem } from "./rollback"

type Scope = { resolve<T = unknown>(key: string): T }

/** Reads the current stock of the changed levels and the later human edits, and plans the undo. */
export async function planImportRollback(scope: Scope, importId: string): Promise<{ changes: AppliedChange[]; items: RollbackItem[] }> {
  const record = await ledgerService(scope).retrieveStockImport(importId).catch(() => null)
  if (!record) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Import not found.")
  if (record.status !== "applied") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Only an applied import can be undone, once.")
  }
  const changes = (record.applied?.changes ?? []) as AppliedChange[]
  if (changes.length === 0) return { changes, items: [] }
  const db = dbOf(scope)
  const itemIds = changes.map((c) => c.inventory_item_id)

  const levels = rowsOf(
    await db.raw(
      `select inventory_item_id, location_id, stocked_quantity::float8 as stocked, reserved_quantity::float8 as reserved
         from inventory_level where inventory_item_id = any(?::text[]) and deleted_at is null`,
      [pgArray(itemIds)]
    )
  )
  const current = new Map(
    levels.map((l) => [`${l.inventory_item_id}|${l.location_id}`, { stocked: Number(l.stocked), reserved: Number(l.reserved) }])
  )

  // Later physical edits and heuristic order attribution both block undo. A
  // reconciler cannot prove that a matching delta was not a staff recount.
  // Legacy physical order rows have no marker: only an explicit JSON false
  // records atomic provenance. A source, actor or order link is not proof.
  const later = rowsOf(
    await db.raw(
      `with later_movements as (
       select m.inventory_item_id, m.location_id, m.reason,
              (m.metadata ->> 'attribution_inferred' = 'true' or
                (m.reason in ('order_fulfilled', 'order_canceled', 'fulfillment_canceled', 'return_restock')
                 and m.metadata -> 'attribution_inferred' is distinct from 'false'::jsonb)) as inferred
         from inventory_movement m
        where m.inventory_item_id = any(?::text[])
          and (m.stocked_after <> m.stocked_before or m.reason = 'unit_conversion')
          and coalesce(m.import_id, '') <> ?
          and m.created_at > (select min(i.created_at) from inventory_movement i
                               where i.import_id = ? and i.reason in ('restock_import', 'stock_removed', 'converted_to_product')
                                 and i.inventory_item_id = m.inventory_item_id and i.location_id = m.location_id)
       ) select * from later_movements where reason = any(?::text[]) or inferred`,
      [
        pgArray(itemIds),
        importId,
        importId,
        pgArray(HUMAN_STOCK_REASONS),
      ]
    )
  )
  const laterEdits = new Map<string, RollbackBlocker[]>()
  for (const r of later) {
    const key = `${r.inventory_item_id}|${r.location_id}`
    laterEdits.set(key, [...(laterEdits.get(key) ?? []), r.inferred ? "inferred_attribution" : r.reason as RollbackBlocker])
  }
  const planned = planRollback(changes, current, laterEdits)
  // A "Make units" run moves grams out of one pool and units into another: undo both or neither.
  return { changes, items: record.file_name === "Make units" ? allOrNothing(planned) : planned }
}
