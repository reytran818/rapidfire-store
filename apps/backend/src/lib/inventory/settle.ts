import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { WAREHOUSE_NAME } from "../forecasting/config"
import { type LedgerStore, type LevelKey, type MovementContext, type MovementRow, reconcileLevel } from "./ledger"
import { type KnexLike, knexLedgerStore, rowsOf } from "./ledger-store"

// Container-level entry points of the ledger. Every one is safe to call any
// number of times: it records only what is not recorded yet.

type Scope = { resolve<T = unknown>(key: string): T }

export function dbOf(scope: Scope): KnexLike {
  return scope.resolve<KnexLike>(ContainerRegistrationKeys.PG_CONNECTION)
}

export function storeOf(scope: Scope): LedgerStore {
  return knexLedgerStore(dbOf(scope))
}

async function rows(db: KnexLike, sql: string, bindings: readonly unknown[] = []) {
  return rowsOf(await db.raw(sql, bindings))
}

/** The stock location the shop sells from. */
export async function warehouseId(db: KnexLike): Promise<string | null> {
  const [row] = await rows(db, `select id from stock_location where name = ? and deleted_at is null limit 1`, [WAREHOUSE_NAME])
  return row?.id ?? null
}

/** Reconciles every level of the given inventory items (all locations). */
export async function settleItems(
  scope: Scope,
  itemIds: string[],
  context: MovementContext = {}
): Promise<MovementRow[]> {
  const ids = [...new Set(itemIds.filter(Boolean))]
  if (ids.length === 0) return []
  const db = dbOf(scope)
  // Levels that exist now, plus levels that were recorded before (they may have been deleted).
  const keys = await rows(
    db,
    `select inventory_item_id, location_id from inventory_level where inventory_item_id = any(?::text[]) and deleted_at is null
     union
     select inventory_item_id, location_id from inventory_movement where inventory_item_id = any(?::text[])`,
    [pgArray(ids), pgArray(ids)]
  )
  const store = storeOf(scope)
  const written: MovementRow[] = []
  for (const key of keys) {
    written.push(...(await reconcileLevel(store, key as LevelKey, context)))
  }
  return written
}

/** Reconciles the level an inventory-level event is about. */
export async function settleLevelById(scope: Scope, levelId: string, context: MovementContext = {}) {
  const db = dbOf(scope)
  const [row] = await rows(db, `select inventory_item_id, location_id from inventory_level where id = ?`, [levelId])
  if (!row) return []
  return reconcileLevel(storeOf(scope), row as LevelKey, context)
}

/** The inventory items an order's lines draw from (sizes of a pooled product share one). */
export async function inventoryItemsOfOrder(scope: Scope, orderId: string): Promise<string[]> {
  const list = await rows(
    dbOf(scope),
    `select distinct pvii.inventory_item_id
       from order_item oi
       join order_line_item li on li.id = oi.item_id
       join product_variant_inventory_item pvii on pvii.variant_id = li.variant_id and pvii.deleted_at is null
      where oi.order_id = ?`,
    [orderId]
  )
  return list.map((r) => r.inventory_item_id as string)
}

/** Reconciles everything an order may have moved, attributing the change to it. */
export async function settleOrder(scope: Scope, orderId: string, context: MovementContext = {}) {
  const items = await inventoryItemsOfOrder(scope, orderId)
  return settleItems(scope, items, { ...context, order_id: context.order_id ?? orderId })
}

/**
 * Compares every live level with its newest ledger row and records the differences
 * (also writes the starting-point rows on the first run). The safety net behind the
 * event subscribers: events can be lost, SQL can bypass Medusa.
 */
export async function reconcileAll(
  scope: Scope,
  options: { source?: MovementContext["source"]; note?: string } = {}
): Promise<{ levels: number; baselines: number; changes: number }> {
  const db = dbOf(scope)
  const levels = await rows(
    db,
    `select il.inventory_item_id, il.location_id, round(il.stocked_quantity)::int as stocked, round(il.reserved_quantity)::int as reserved,
            m.stocked_after, m.reserved_after
       from inventory_level il
       left join lateral (
         select stocked_after, reserved_after from inventory_movement
          where inventory_item_id = il.inventory_item_id and location_id = il.location_id
          order by created_at desc, id desc limit 1
       ) m on true
      where il.deleted_at is null`
  )
  // Levels whose last row says there is stock but which no longer exist.
  const gone = await rows(
    db,
    `select m.inventory_item_id, m.location_id
       from (select distinct on (inventory_item_id, location_id) inventory_item_id, location_id, stocked_after, reserved_after
               from inventory_movement order by inventory_item_id, location_id, created_at desc, id desc) m
      where (m.stocked_after <> 0 or m.reserved_after <> 0)
        and not exists (select 1 from inventory_level il where il.inventory_item_id = m.inventory_item_id
                           and il.location_id = m.location_id and il.deleted_at is null)`
  )
  const store = storeOf(scope)
  let baselines = 0
  let changes = 0
  const context: MovementContext = { source: options.source ?? "job", note: options.note }
  for (const level of levels) {
    const hasRow = level.stocked_after !== null && level.stocked_after !== undefined
    if (hasRow && Number(level.stocked_after) === Number(level.stocked) && Number(level.reserved_after) === Number(level.reserved)) {
      continue
    }
    const written = await reconcileLevel(store, level as LevelKey, hasRow ? { ...context, note: context.note ?? "Found at the periodic check; no event recorded it." } : context)
    for (const row of written) {
      if (row.reason === "baseline") baselines++
      else changes++
    }
  }
  for (const level of gone) {
    changes += (await reconcileLevel(store, level as LevelKey, context)).length
  }
  return { levels: levels.length, baselines, changes }
}

/** A Postgres text[] literal for `?::text[]`. */
export function pgArray(values: readonly string[]): string {
  return `{${values.map((v) => `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`
}
