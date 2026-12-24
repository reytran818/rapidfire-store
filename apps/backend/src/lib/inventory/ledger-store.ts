import { generateEntityId } from "@medusajs/framework/utils"
import type { LedgerStore, LedgerTx, LevelKey, MovementRow } from "./ledger"
import type { Attribution } from "./reasons"

// Knex-backed LedgerStore. Only reads Medusa's inventory/reservation/order
// tables; it writes only inventory_movement.

type Raw = { rows?: Array<Record<string, any>> } | Array<Record<string, any>>

/** The slice of a Knex instance / transaction used here. */
export type KnexLike = {
  raw(sql: string, bindings?: readonly unknown[]): Promise<any>
  transaction<T>(fn: (trx: KnexLike) => Promise<T>): Promise<T>
}

export function rowsOf(result: Raw): Array<Record<string, any>> {
  return Array.isArray(result) ? result : (result?.rows ?? [])
}

async function query(db: KnexLike, sql: string, bindings: readonly unknown[] = []) {
  return rowsOf(await db.raw(sql, bindings))
}

const MOVEMENT_COLUMNS = `id, inventory_item_id, location_id, sku, item_title, reason, source,
  stocked_before, stocked_after, reserved_before, reserved_after, actor_id, order_id, import_id, ref, note, metadata, created_at`

export function toMovementRow(r: Record<string, any>): MovementRow {
  return {
    id: r.id,
    created_at: new Date(r.created_at).toISOString(),
    inventory_item_id: r.inventory_item_id,
    location_id: r.location_id,
    sku: r.sku ?? null,
    item_title: r.item_title ?? null,
    reason: r.reason,
    source: r.source,
    stocked_before: Number(r.stocked_before),
    stocked_after: Number(r.stocked_after),
    reserved_before: Number(r.reserved_before),
    reserved_after: Number(r.reserved_after),
    actor_id: r.actor_id ?? null,
    order_id: r.order_id ?? null,
    import_id: r.import_id ?? null,
    ref: r.ref ?? null,
    note: r.note ?? null,
    metadata: r.metadata ?? null,
  }
}

function txOf(trx: KnexLike): LedgerTx {
  return {
    async currentLevel(key) {
      const [row] = await query(
        trx,
        `select stocked_quantity::float8 as stocked, reserved_quantity::float8 as reserved
           from inventory_level
          where inventory_item_id = ? and location_id = ? and deleted_at is null`,
        [key.inventory_item_id, key.location_id]
      )
      return row ? { stocked: Number(row.stocked), reserved: Number(row.reserved) } : null
    },
    async lastMovement(key) {
      const [row] = await query(
        trx,
        `select stocked_after, reserved_after, created_at::text as created_at from inventory_movement
          where inventory_item_id = ? and location_id = ?
          order by inventory_movement.created_at desc, id desc limit 1`,
        [key.inventory_item_id, key.location_id]
      )
      return row
        ? {
            stocked: Number(row.stocked_after),
            reserved: Number(row.reserved_after),
            created_at: String(row.created_at),
          }
        : null
    },
    async itemInfo(itemId) {
      const [row] = await query(trx, `select sku, title from inventory_item where id = ?`, [itemId])
      return { sku: row?.sku ?? null, item_title: row?.title ?? null }
    },
    async attribution(key, since): Promise<Attribution> {
      // The lookback only finds candidates. Compare exact timestamps in SQL,
      // preserving microseconds so recorded changes are not counted again.
      const rows = await query(
        trx,
        `select r.id, r.deleted_at,
                coalesce(r.created_at > ?::timestamptz, true) as created_since,
                coalesce(r.deleted_at > ?::timestamptz, false) as removed_since,
                coalesce(r.updated_at > ?::timestamptz, false) as updated_since,
                (select oi.order_id from order_item oi where oi.item_id = r.line_item_id limit 1) as order_id,
                (select (o.status = 'canceled' or o.canceled_at is not null)
                   from order_item oi join "order" o on o.id = oi.order_id
                  where oi.item_id = r.line_item_id limit 1) as canceled
           from reservation_item r
          where r.inventory_item_id = ? and r.location_id = ?
            and (? :: timestamptz is null
                 or r.created_at >= (? :: timestamptz) - interval '5 seconds'
                 or r.deleted_at >= (? :: timestamptz) - interval '5 seconds'
                 or r.updated_at >= (? :: timestamptz) - interval '5 seconds')`,
        [since, since, since, key.inventory_item_id, key.location_id, since, since, since, since]
      )
      const created: Attribution["created"] = []
      const removed: Attribution["removed"] = []
      const updated: NonNullable<Attribution["updated"]> = []
      for (const r of rows) {
        if (r.removed_since) {
          removed.push({ order_id: r.order_id ?? null, canceled: r.canceled === true })
        } else if (r.created_since) {
          created.push({ order_id: r.order_id ?? null })
        } else if (!r.deleted_at && r.updated_since) {
          updated.push({ order_id: r.order_id ?? null, canceled: r.canceled === true })
        }
      }
      // Reservation edits alone never prove fulfillment or cancellation. Read
      // the applied native action and completed physical quantities for both.
      const fulfillments = since && (removed.length || updated.length || created.length) ? await query(
        trx,
        `select oi.order_id, (f.canceled_at is not null) as canceled, fi.quantity::float8 as quantity
           from fulfillment_item fi
           join fulfillment f on f.id = fi.fulfillment_id and f.deleted_at is null
           join lateral (select order_id from order_item where item_id = fi.line_item_id limit 1) oi on true
          where fi.deleted_at is null and fi.inventory_item_id = ? and f.location_id = ?
            and exists (
              select 1 from order_change_action a join order_change c on c.id = a.order_change_id
               where a.deleted_at is null and a.applied = true
                 and c.deleted_at is null and c.status = 'confirmed' and c.confirmed_at > ?::timestamptz
                 and c.order_id = oi.order_id and a.reference_id = f.id
                 and a.details ->> 'reference_id' = fi.line_item_id
                 and ((f.canceled_at is null and a.action = 'FULFILL_ITEM')
                   or (f.canceled_at > ?::timestamptz and a.action = 'CANCEL_ITEM_FULFILLMENT'))
            )`,
        [key.inventory_item_id, key.location_id, since, since]
      ) : []
      // A return handler may still be queued when a restock flush gets here.
      // Require the inventory step's durable receipt as well as the order action.
      // No clock slack: an older receipt must not explain a later staff count.
      const receipts = since ? await query(
        trx,
        `select c.id, c.order_id, (proof ->> 'stocked')::float8 as stocked,
                il.stocked_quantity::float8 as current_stocked,
                sum((a.details ->> 'quantity')::numeric * pvii.required_quantity)::float8 as quantity
           from order_change c
           join order_change_action a on a.order_change_id = c.id and a.deleted_at is null
           join "return" r on r.id = c.return_id and r.deleted_at is null
           join order_line_item li on li.id = a.details ->> 'reference_id'
           join product_variant v on v.id = li.variant_id and v.deleted_at is null and v.manage_inventory = true
           join product_variant_inventory_item pvii on pvii.variant_id = v.id and pvii.deleted_at is null
           join lateral jsonb_array_elements(c.metadata -> 'inventory_receipt' -> 'levels') proof
             on proof ->> 'inventory_item_id' = pvii.inventory_item_id and proof ->> 'location_id' = r.location_id
           join inventory_level il on il.inventory_item_id = pvii.inventory_item_id and il.location_id = r.location_id
             and il.deleted_at is null
          where c.deleted_at is null and c.status = 'confirmed' and c.confirmed_at > ?::timestamptz
            and a.applied = true and a.action = 'RECEIVE_RETURN_ITEM'
            and r.canceled_at is null and r.status in ('received', 'partially_received')
            and r.location_id = ? and pvii.inventory_item_id = ?
          group by c.id, c.order_id, proof, il.stocked_quantity
          having (proof ->> 'quantity')::numeric = sum((a.details ->> 'quantity')::numeric * pvii.required_quantity)`,
        [since, key.location_id, key.inventory_item_id]
      ) : []
      // Several delayed receipts must form one uninterrupted chain ending at
      // the live level. A stale receipt cannot explain a later staff increase.
      let expectedStock = Number(receipts[0]?.current_stocked ?? 0) - receipts.reduce((sum, r) => sum + Number(r.quantity), 0)
      const chained = [...receipts].sort((a, b) => Number(a.stocked) - Number(b.stocked)).every((r) => {
        expectedStock += Number(r.quantity)
        return Number(r.quantity) > 0 && expectedStock === Number(r.stocked)
      })
      return {
        created, removed, updated,
        fulfilled: fulfillments.filter((r) => !r.canceled).map((r) => ({ order_id: r.order_id ?? null, quantity: Number(r.quantity) })),
        fulfillmentCanceled: fulfillments.filter((r) => r.canceled).map((r) => ({ order_id: r.order_id ?? null, quantity: Number(r.quantity) })),
        returned: chained ? receipts.map((r) => ({ order_id: r.order_id ?? null, quantity: Number(r.quantity) })) : [],
      }
    },
    async insert(row) {
      const id = generateEntityId("", "invmv")
      // clock_timestamp(): the row's time is when it is written, under the level lock, so rows of
      // one level are strictly ordered (now() would be the transaction's start).
      const [saved] = await query(
        trx,
        `insert into inventory_movement
           (id, inventory_item_id, location_id, sku, item_title, reason, source,
            stocked_before, stocked_after, reserved_before, reserved_after,
            actor_id, order_id, import_id, ref, note, metadata, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, clock_timestamp(), clock_timestamp())
         returning ${MOVEMENT_COLUMNS}`,
        [
          id,
          row.inventory_item_id,
          row.location_id,
          row.sku,
          row.item_title,
          row.reason,
          row.source,
          row.stocked_before,
          row.stocked_after,
          row.reserved_before,
          row.reserved_after,
          row.actor_id,
          row.order_id,
          row.import_id,
          row.ref,
          // Receiving bounds each input note, then combines notes with row labels.
          // Persist that complete aggregate rather than applying the per-row limit again.
          row.note || null,
          JSON.stringify(row.metadata ?? null),
        ]
      )
      return toMovementRow(saved)
    },
  }
}

export function knexLedgerStore(db: KnexLike): LedgerStore {
  return {
    withLevelLock: (key: LevelKey, fn) =>
      db.transaction(async (trx) => {
        await trx.raw(`select pg_advisory_xact_lock(hashtext(?))`, [`invmov:${key.inventory_item_id}:${key.location_id}`])
        return fn(txOf(trx))
      }),
  }
}
