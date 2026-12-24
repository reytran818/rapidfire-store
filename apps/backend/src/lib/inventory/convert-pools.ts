import type { ICachingModuleService, ILockingModule } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { loadCatalogIndex } from "./restock/catalog-index"
import { dbOf, warehouseId } from "./settle"
import { knexLedgerStore, rowsOf, type KnexLike } from "./ledger-store"
import { reconcileLevel } from "./ledger"
import { planPoolConversion } from "./weight"

/** Medusa's yargs positional args omit tokens after -- in this installed version. */
export function conversionConfirmed(args: string[], argv: string[]): boolean {
  const separator = argv.indexOf("--")
  const requested = separator >= 0 ? argv.slice(separator + 1) : args
  if (requested.some((arg) => arg !== "--confirm")) throw new Error("Only --confirm is supported; omit it for a dry run.")
  return requested.includes("--confirm")
}

type Scope = { resolve<T = unknown>(key: string): T }

async function snapshot(db: KnexLike, itemId: string, lock = false) {
  const suffix = lock ? " for update" : ""
  const items = rowsOf(await db.raw(`select id, sku, metadata, updated_at from inventory_item where id = ? and deleted_at is null${suffix}`, [itemId]))
  const levels = rowsOf(await db.raw(`select id, location_id, stocked_quantity, reserved_quantity, incoming_quantity, updated_at from inventory_level where inventory_item_id = ? and deleted_at is null order by id${suffix}`, [itemId]))
  const links = rowsOf(await db.raw(`select id, variant_id, required_quantity, updated_at from product_variant_inventory_item where inventory_item_id = ? and deleted_at is null order by id${suffix}`, [itemId]))
  const reservations = rowsOf(await db.raw(`select id, location_id, quantity, updated_at from reservation_item where inventory_item_id = ? and deleted_at is null order by id${suffix}`, [itemId]))
  const variants = rowsOf(await db.raw(`select id, title, metadata, updated_at from product_variant where id in
    (select variant_id from product_variant_inventory_item where inventory_item_id = ? and deleted_at is null)
    and deleted_at is null order by id${suffix}`, [itemId]))
  const products = rowsOf(await db.raw(`select id, metadata, updated_at from product where id in
    (select product_id from product_variant where id in
      (select variant_id from product_variant_inventory_item where inventory_item_id = ? and deleted_at is null))
    and deleted_at is null order by id${suffix}`, [itemId]))
  return { item: items[0], levels, links, reservations, variants, products }
}

/** One pool is all-or-nothing. Shared inventory lock matches Medusa's own stock writers. */
export async function convertFlowerPools(scope: Scope, confirm: boolean, report: (line: string) => void, onlyItems?: ReadonlySet<string>) {
  const db = dbOf(scope)
  let caching: ICachingModuleService | undefined
  try { caching = scope.resolve<ICachingModuleService>(Modules.CACHING) } catch { /* Query caching is optional. */ }
  const clearCache = async () => {
    if (confirm && caching?.clear) await caching.clear({ tags: ["InventoryItem:list:*", "InventoryLevel:list:*", "ReservationItem:list:*", "LinkProductVariantInventoryItem:list:*", "ProductVariant:list:*", "Product:list:*"] })
  }
  // A retry clears caches even when every marker was already written, so a
  // previous post-commit invalidation failure can be repaired without rescaling.
  await clearCache()
  const location = await warehouseId(db)
  if (!location) throw new Error("Warehouse not found.")
  const index = await loadCatalogIndex(db, location)
  const locking = scope.resolve<ILockingModule>(Modules.LOCKING)
  const counts = { converted: 0, planned: 0, skipped: 0, refused: 0 }
  for (const item of index.items.filter((i) => i.sku?.endsWith("-pool") && (!onlyItems || onlyItems.has(i.inventory_item_id)))) {
    try {
      const original = await db.transaction((trx) => snapshot(trx, item.inventory_item_id))
      if (original.item?.metadata?.stock_unit === "half_gram") {
        report(`${item.sku}: skipped, already half-grams`)
        counts.skipped++
        continue
      }
      if (original.reservations.some((r) => !original.levels.some((level) => level.location_id === r.location_id))) {
        throw new Error("An active reservation has no stock level; left unchanged.")
      }
      const plans = original.levels.map((level) => ({
        level,
        plan: planPoolConversion({
          stock_unit: original.item?.metadata?.stock_unit,
          stocked: Number(level.stocked_quantity),
          reserved: Number(level.reserved_quantity),
          reservations: original.reservations.filter((r) => r.location_id === level.location_id).map((r) => Number(r.quantity)),
          sizes: original.links.map((link) => ({ title: original.variants.find((v) => v.id === link.variant_id)?.title ?? "", required: Number(link.required_quantity) })),
        }),
      }))
      if (!plans.length || plans.every((p) => !p.plan)) {
        report(`${item.sku}: skipped, pack pool or no level`)
        counts.skipped++
        continue
      }
      if (plans.some((p) => !p.plan)) throw new Error("Pool locations do not have one consistent weight model.")
      const factor = plans[0].plan!.factor
      for (const { level, plan } of plans) {
        if (plan!.factor !== factor) throw new Error("Pool locations have different conversion factors.")
        if (!Number.isSafeInteger(Number(level.incoming_quantity) * factor)) throw new Error("Incoming count is not an exact integer.")
        report(`${item.sku} ${level.location_id}: stocked ${level.stocked_quantity} -> ${plan!.stocked}, reserved ${level.reserved_quantity} -> ${plan!.reserved}; factor ${factor}; sellable ${plan!.sellable_before.join("/")} -> ${plan!.sellable_after.join("/")}${confirm ? " (pending write)" : " (dry run)"}`)
      }
      counts.planned++
      if (!confirm) continue
      const written = await locking.execute(item.inventory_item_id, () => db.transaction(async (trx) => {
        const current = await snapshot(trx, item.inventory_item_id, true)
        if (JSON.stringify(current) !== JSON.stringify(original)) return false
        // Lock all ledger levels in stable order before changing any live count.
        for (const { level } of plans) {
          await trx.raw("select pg_advisory_xact_lock(hashtext(?))", [`invmov:${item.inventory_item_id}:${level.location_id}`])
          await reconcileLevel(knexLedgerStore(trx), { inventory_item_id: item.inventory_item_id, location_id: level.location_id }, { source: "script" })
        }
        // Both Medusa's numeric columns and its BigNumber mirrors must change together.
        for (const { level, plan } of plans) {
          const incoming = Number(level.incoming_quantity) * factor
          await trx.raw(`update inventory_level set stocked_quantity = ?, raw_stocked_quantity = ?::jsonb,
            reserved_quantity = ?, raw_reserved_quantity = ?::jsonb, incoming_quantity = ?, raw_incoming_quantity = ?::jsonb,
            updated_at = clock_timestamp() where id = ?`, [plan!.stocked, raw(plan!.stocked), plan!.reserved, raw(plan!.reserved), incoming, raw(incoming), level.id])
        }
        for (const r of current.reservations) {
          const quantity = Number(r.quantity) * factor
          await trx.raw("update reservation_item set quantity = ?, raw_quantity = ?::jsonb, updated_at = clock_timestamp() where id = ?", [quantity, raw(quantity), r.id])
        }
        // Explicit legacy alert levels were in the old pool unit. Keep their
        // physical threshold while subsequent staff entry is in grams.
        await trx.raw(`update product_variant set metadata = jsonb_set(metadata, '{low_stock_threshold}', to_jsonb(floor((metadata ->> 'low_stock_threshold')::numeric) * ? / 2)), updated_at = clock_timestamp()
          where id in (select variant_id from product_variant_inventory_item where inventory_item_id = ? and deleted_at is null)
            and (metadata ->> 'low_stock_threshold') ~ '^[0-9]+([.][0-9]+){0,1}$'`, [factor, item.inventory_item_id])
        await trx.raw(`update product set metadata = jsonb_set(metadata, '{low_stock_threshold}', to_jsonb(floor((metadata ->> 'low_stock_threshold')::numeric) * ? / 2)), updated_at = clock_timestamp()
          where id in (select v.product_id from product_variant v join product_variant_inventory_item l on l.variant_id = v.id where l.inventory_item_id = ? and l.deleted_at is null)
            and (metadata ->> 'low_stock_threshold') ~ '^[0-9]+([.][0-9]+){0,1}$'`, [factor, item.inventory_item_id])
        // Supplier packs were also expressed in the old pool unit. Preserve
        // their physical quantity and mark grams so a retry cannot scale twice.
        await trx.raw(`update product set metadata = metadata || jsonb_build_object(
            'reorder_pack_size', floor((metadata ->> 'reorder_pack_size')::numeric) * ? / 2,
            'reorder_pack_size_unit', 'g'), updated_at = clock_timestamp()
          where id in (select v.product_id from product_variant v join product_variant_inventory_item l on l.variant_id = v.id where l.inventory_item_id = ? and l.deleted_at is null)
            and (metadata ->> 'reorder_pack_size') ~ '^[0-9]+([.][0-9]+){0,1}$'
            and coalesce(metadata ->> 'reorder_pack_size_unit', 'legacy_pool_units') = 'legacy_pool_units'`, [factor, item.inventory_item_id])
        // Observations must retain their physical meaning after the unit changes.
        await trx.raw("update forecast_stock_day set available = available * ?, stocked = stocked * ?, reserved = reserved * ?, updated_at = clock_timestamp() where inventory_item_id = ?", [factor, factor, factor, item.inventory_item_id])
        for (const [i, link] of current.links.entries()) {
          await trx.raw("update product_variant_inventory_item set required_quantity = ?, updated_at = clock_timestamp() where id = ?", [plans[0].plan!.required[i], link.id])
        }
        await trx.raw(`update inventory_item set metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('stock_unit', 'half_gram', 'stock_conversion_factor', ?::integer, 'stock_converted_at', clock_timestamp()), updated_at = clock_timestamp() where id = ?`, [factor, item.inventory_item_id])
        for (const { level } of plans) {
          await reconcileLevel(knexLedgerStore(trx), { inventory_item_id: item.inventory_item_id, location_id: level.location_id }, { source: "script", reason: "unit_conversion", metadata: { stock_unit: "half_gram", conversion_factor: factor }, note: "Unit conversion only; sellable quantities unchanged." })
        }
        const verified = await snapshot(trx, item.inventory_item_id)
        if (verified.item?.metadata?.stock_unit !== "half_gram") throw new Error("The unit marker was not saved.")
        for (const { level, plan } of plans) {
          const live = verified.levels.find((l) => l.id === level.id)
          if (!live || Number(live.stocked_quantity) !== plan!.stocked || Number(live.reserved_quantity) !== plan!.reserved) throw new Error("Live stock does not match the conversion plan.")
          const sellable = verified.links.map((l) => Math.floor((Number(live.stocked_quantity) - Number(live.reserved_quantity)) / Number(l.required_quantity)))
          if (JSON.stringify(sellable) !== JSON.stringify(plan!.sellable_before)) throw new Error("Live sellable counts changed; conversion rolled back.")
        }
        for (const reservation of original.reservations) {
          if (Number(verified.reservations.find((r) => r.id === reservation.id)?.quantity) !== Number(reservation.quantity) * factor) throw new Error("A reservation was not scaled; conversion rolled back.")
        }
        return true
      }), { timeout: 5, expire: 120 })
      if (written) {
        counts.converted++
        report(`${item.sku}: converted`)
      } else {
        counts.skipped++
        report(`${item.sku}: skipped, live state changed`)
      }
    } catch (e) {
      counts.refused++
      report(`${item.sku}: refused, ${(e as Error).message}`)
    }
  }
  await clearCache()
  report(`Flower conversion: ${JSON.stringify(counts)}; ${confirm ? "write" : "dry run"}`)
  return counts
}

const raw = (n: number) => JSON.stringify({ value: String(n), precision: 20 })
