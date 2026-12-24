import { generateEntityId } from "@medusajs/framework/utils"
import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { type AverageState, applyReceipt, planReceiptUndo } from "./receipt"

// SQL access for the costing tables. Everything here runs on the connection it is given, so a receipt, its average
// and the stock change commit (or roll back) together when the caller passes the transaction's connection.
// Money columns are Medusa big numbers: the plain column plus a raw_ jsonb twin that must be written together.

/** A Postgres text[] literal (kept local so tests that mock the inventory settle module stay independent). */
export const pgArray = (values: readonly string[]) => `{${values.map((v) => `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`

export const bn = (value: number | bigint) => JSON.stringify({ value: String(value), precision: 20 })

export const newId = (prefix: string) => generateEntityId(undefined, prefix)

export type AverageRow = AverageState & { last_receipt_id: string | null; last_supplier: string | null }

export async function loadAverages(db: KnexLike, itemIds: readonly string[], forUpdate = false): Promise<Map<string, AverageRow>> {
  if (itemIds.length === 0) return new Map()
  const rows = rowsOf(
    await db.raw(
      `select inventory_item_id, value_micro::text as value_micro, units, last_receipt_id, last_supplier
         from cost_average where inventory_item_id = any(?::text[]) and deleted_at is null${forUpdate ? " order by inventory_item_id for update" : ""}`,
      [pgArray([...itemIds])]
    )
  )
  return new Map(rows.map((r) => [r.inventory_item_id as string, { value_micro: Number(r.value_micro), units: Number(r.units), last_receipt_id: r.last_receipt_id ?? null, last_supplier: r.last_supplier ?? null }]))
}

async function putAverage(db: KnexLike, itemId: string, state: AverageState, receiptId: string | null, supplier: string | null) {
  await db.raw(
    `insert into cost_average (inventory_item_id, value_micro, raw_value_micro, units, last_receipt_id, last_supplier)
       values (?, ?::numeric, ?::jsonb, ?, ?, ?)
     on conflict (inventory_item_id) do update set value_micro = excluded.value_micro, raw_value_micro = excluded.raw_value_micro,
       units = excluded.units, last_receipt_id = excluded.last_receipt_id,
       last_supplier = excluded.last_supplier, updated_at = now(), deleted_at = null`,
    [itemId, String(state.value_micro), bn(state.value_micro), state.units, receiptId, supplier]
  )
}

type ReceiptInsert = {
  id: string
  inventory_item_id: string
  import_id: string | null
  production_id?: string | null
  kind: "receipt" | "undo"
  costed: boolean
  units: number
  total_micro: number
  before: AverageState | null
  after: AverageState | null
  supplier: string | null
  note?: string | null
  actor_id: string | null
  reverses_id?: string | null
}

async function insertReceipt(db: KnexLike, r: ReceiptInsert) {
  await db.raw(
    `insert into cost_receipt (id, inventory_item_id, import_id, production_id, kind, costed, units, total_micro, raw_total_micro,
        before_value_micro, raw_before_value_micro, before_units, after_value_micro, raw_after_value_micro, after_units,
        supplier, cost_note, actor_id, reverses_id, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?::numeric, ?::jsonb, ?::numeric, ?::jsonb, ?, ?::numeric, ?::jsonb, ?, ?, ?, ?, ?, clock_timestamp(), clock_timestamp())`,
    [
      r.id, r.inventory_item_id, r.import_id, r.production_id ?? null, r.kind, r.costed, r.units, String(r.total_micro), bn(r.total_micro),
      r.before ? String(r.before.value_micro) : null, r.before ? bn(r.before.value_micro) : null, r.before?.units ?? null,
      r.after ? String(r.after.value_micro) : null, r.after ? bn(r.after.value_micro) : null, r.after?.units ?? null,
      r.supplier, r.note ?? null, r.actor_id, r.reverses_id ?? null,
    ]
  )
}

export type ReceivedChange = {
  inventory_item_id: string
  /** Stocked quantity just before the receipt. */
  before: number
  delta: number
  cost?: { total_micro: number; costed_units: number; uncosted_units: number; supplier: string | null } | null
}

/**
 * Records the cost side of an applied restock: one costed receipt (average updated) and/or one "cost unknown" receipt
 * per receiving item. Removals and rows that do not add stock write nothing. Call inside the stock write's transaction.
 */
export async function recordReceipts(db: KnexLike, input: { import_id: string | null; production_id?: string | null; changes: readonly ReceivedChange[]; actor_id: string | null }) {
  const adds = input.changes.filter((c) => c.delta > 0 && c.cost)
  const averages = await loadAverages(db, adds.map((c) => c.inventory_item_id), true)
  let costed = 0
  let unknown = 0
  for (const change of adds) {
    const cost = change.cost!
    let current: AverageState | null = averages.get(change.inventory_item_id) ?? null
    if (cost.costed_units > 0) {
      const effect = applyReceipt(current, change.before, cost.costed_units, cost.total_micro)
      const id = newId("costrc")
      await insertReceipt(db, { id, inventory_item_id: change.inventory_item_id, import_id: input.import_id, production_id: input.production_id, kind: "receipt", costed: true, units: cost.costed_units, total_micro: cost.total_micro, before: effect.before, after: effect.after, supplier: cost.supplier, actor_id: input.actor_id })
      await putAverage(db, change.inventory_item_id, effect.after!, id, cost.supplier)
      current = effect.after
      costed++
    }
    if (cost.uncosted_units > 0) {
      await insertReceipt(db, { id: newId("costrc"), inventory_item_id: change.inventory_item_id, import_id: input.import_id, production_id: input.production_id, kind: "receipt", costed: false, units: cost.uncosted_units, total_micro: 0, before: current, after: current, supplier: cost.supplier, actor_id: input.actor_id })
      unknown++
    }
  }
  return { costed, unknown }
}

export type UndoReport = { undone: number; kept: Array<{ inventory_item_id: string; reason: string }> }

/**
 * Undoes the cost effect of a restock import for the items whose stock was restored. A costed receipt is peeled off
 * only while it is still the newest effect on the average; otherwise the average is kept and the item is reported.
 */
export async function undoReceipts(db: KnexLike, input: { import_id: string; item_ids: readonly string[]; actor_id: string | null }): Promise<UndoReport> {
  const report: UndoReport = { undone: 0, kept: [] }
  if (input.item_ids.length === 0) return report
  const averages = await loadAverages(db, input.item_ids, true)
  for (const itemId of input.item_ids) {
    const receipts = rowsOf(
      await db.raw(
        `select r.id, r.costed, r.units, r.total_micro::text as total_micro, r.before_value_micro::text as bv, r.before_units, r.after_value_micro::text as av, r.after_units, r.supplier
           from cost_receipt r
          where r.import_id = ? and r.inventory_item_id = ? and r.kind = 'receipt'
            and not exists (select 1 from cost_receipt u where u.reverses_id = r.id)
          order by r.created_at desc, r.id desc`,
        [input.import_id, itemId]
      )
    )
    for (const r of receipts) {
      if (!r.costed) {
        await insertReceipt(db, { id: newId("costrc"), inventory_item_id: itemId, import_id: input.import_id, kind: "undo", costed: false, units: Number(r.units), total_micro: 0, before: averages.get(itemId) ?? null, after: averages.get(itemId) ?? null, supplier: r.supplier ?? null, actor_id: input.actor_id, reverses_id: r.id })
        report.undone++
        continue
      }
      const before = r.bv === null ? null : { value_micro: Number(r.bv), units: Number(r.before_units) }
      const after = r.av === null ? null : { value_micro: Number(r.av), units: Number(r.after_units) }
      const current = averages.get(itemId) ?? null
      const plan = planReceiptUndo({ id: r.id, before, after }, current?.last_receipt_id ?? null)
      if (!plan.ok) {
        report.kept.push({ inventory_item_id: itemId, reason: plan.reason })
        continue
      }
      const undoId = newId("costrc")
      await insertReceipt(db, { id: undoId, inventory_item_id: itemId, import_id: input.import_id, kind: "undo", costed: true, units: Number(r.units), total_micro: Number(r.total_micro), before: current, after: plan.restore, supplier: r.supplier ?? null, actor_id: input.actor_id, reverses_id: r.id })
      if (plan.restore) {
        const [previous] = rowsOf(
          await db.raw(
            `select r2.id, r2.supplier from cost_receipt r2
              where r2.inventory_item_id = ? and r2.kind = 'receipt' and r2.costed and r2.id <> ?
                and not exists (select 1 from cost_receipt u where u.reverses_id = r2.id)
              order by r2.created_at desc, r2.id desc limit 1`,
            [itemId, r.id]
          )
        )
        await putAverage(db, itemId, plan.restore, previous?.id ?? null, previous?.supplier ?? null)
        averages.set(itemId, { ...plan.restore, last_receipt_id: previous?.id ?? null, last_supplier: previous?.supplier ?? null })
      } else {
        await db.raw(`delete from cost_average where inventory_item_id = ?`, [itemId])
        averages.delete(itemId)
      }
      report.undone++
    }
  }
  return report
}
