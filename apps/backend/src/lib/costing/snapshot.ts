import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { bn, loadAverages, newId, pgArray } from "./store"
import { type CostFacts, type Draw, type LineIn, type MaterialRow, type Profile, planLineSnapshots } from "./size-cost"
import { type DeliveryCostRule, resolveDeliveryCost } from "./delivery"

// Reading the facts that unit costs depend on, and writing the two snapshots: the cost of each order line when the order
// is paid, and the delivery cost of an order when it ships. Snapshots are written once (unique per line / order) and
// never rewritten, so later receipts and price changes cannot move past profit.

type Db = KnexLike

export async function loadMaterials(db: Db): Promise<Map<string, MaterialRow>> {
  const rows = rowsOf(await db.raw(`select id, name, unit_micro::text as unit_micro, active from cost_material where deleted_at is null order by name`))
  return new Map(rows.map((r) => [r.id as string, { id: r.id, name: r.name, unit_micro: r.unit_micro === null ? null : Number(r.unit_micro), active: r.active === true }]))
}

export async function loadProfiles(db: Db, variantIds?: readonly string[]): Promise<Map<string, Profile>> {
  const rows = rowsOf(
    await db.raw(
      `select variant_id, mode, bulk_inventory_item_id, bulk_half_grams_per_unit, labour_micro::text as labour_micro, materials
         from cost_size_profile where deleted_at is null${variantIds ? " and variant_id = any(?::text[])" : ""}`,
      variantIds ? [pgArray([...variantIds])] : []
    )
  )
  return new Map(
    rows.map((r) => [
      r.variant_id as string,
      {
        variant_id: r.variant_id,
        mode: r.mode,
        bulk_inventory_item_id: r.bulk_inventory_item_id ?? null,
        bulk_half_grams_per_unit: r.bulk_half_grams_per_unit ?? null,
        labour_micro: r.labour_micro === null ? null : Number(r.labour_micro),
        materials: Array.isArray(r.materials) ? r.materials.map((m: any) => ({ material_id: String(m.material_id), quantity: Number(m.quantity) })) : [],
      } satisfies Profile,
    ])
  )
}

export async function loadDraws(db: Db, variantIds: readonly string[]): Promise<Map<string, Draw[]>> {
  if (variantIds.length === 0) return new Map()
  const rows = rowsOf(
    await db.raw(
      `select variant_id, inventory_item_id, required_quantity::float8 as required_quantity
         from product_variant_inventory_item where variant_id = any(?::text[]) and deleted_at is null`,
      [pgArray([...variantIds])]
    )
  )
  const out = new Map<string, Draw[]>()
  for (const r of rows) out.set(r.variant_id, [...(out.get(r.variant_id) ?? []), { inventory_item_id: r.inventory_item_id, required_quantity: Number(r.required_quantity) }])
  return out
}

export async function loadCostFacts(db: Db, variantIds: readonly string[]): Promise<CostFacts> {
  const draws = await loadDraws(db, variantIds)
  const itemIds = [...new Set([...draws.values()].flat().map((d) => d.inventory_item_id))]
  const [averages, profiles, materials] = await Promise.all([loadAverages(db, itemIds), loadProfiles(db, variantIds), loadMaterials(db)])
  return { draws, averages, profiles, materials }
}

export type SnapshotResult = { status: "snapshotted" | "skipped"; reason?: string; lines: number; unknown: number }

/**
 * Snapshots the cost of every line of a PAID, not-canceled, not-draft, native order. Idempotent: lines already
 * snapshotted are left exactly as they were. Imported history is never snapshotted (it has no cost: "cost unknown").
 */
export async function snapshotPaidOrder(db: Db, orderId: string): Promise<SnapshotResult> {
  const [order] = rowsOf(
    await db.raw(
      `select o.id, o.status, o.is_draft_order,
              (o.custom_display_id is not null and o.custom_display_id = o.metadata ->> 'legacy_order_number' and jsonb_exists(o.metadata, 'legacy_order_id')) as legacy,
              exists (select 1 from order_payment_collection opc join payment_collection pc on pc.id = opc.payment_collection_id and pc.deleted_at is null
                       where opc.order_id = o.id and opc.deleted_at is null and pc.status = 'completed') as paid
         from "order" o where o.id = ? and o.deleted_at is null`,
      [orderId]
    )
  )
  if (!order) return { status: "skipped", reason: "no such order", lines: 0, unknown: 0 }
  if (order.legacy) return { status: "skipped", reason: "imported order", lines: 0, unknown: 0 }
  if (order.is_draft_order || order.status === "draft") return { status: "skipped", reason: "draft", lines: 0, unknown: 0 }
  if (order.status === "canceled") return { status: "skipped", reason: "canceled", lines: 0, unknown: 0 }
  if (!order.paid) return { status: "skipped", reason: "not paid", lines: 0, unknown: 0 }

  const lines: LineIn[] = rowsOf(
    await db.raw(
      `select li.id as line_item_id, li.variant_id, li.product_id, oi.quantity::float8 as quantity
         from order_item oi join "order" o on o.id = oi.order_id and oi.version = o.version
         join order_line_item li on li.id = oi.item_id
        where oi.order_id = ? and oi.deleted_at is null and li.deleted_at is null`,
      [orderId]
    )
  ).map((r) => ({ line_item_id: r.line_item_id, variant_id: r.variant_id ?? null, product_id: r.product_id ?? null, quantity: Number(r.quantity) }))
  if (lines.length === 0) return { status: "skipped", reason: "no lines", lines: 0, unknown: 0 }

  const facts = await loadCostFacts(db, [...new Set(lines.map((l) => l.variant_id).filter((v): v is string => !!v))])
  const rows = planLineSnapshots(lines, facts)
  // All of an order's rows in one transaction: a run that stops midway leaves none, never a partial order.
  const written = await db.transaction(async (trx) => {
    let n = 0
    for (const r of rows) {
      const result = rowsOf(
        await trx.raw(
          `insert into cost_sale_snapshot (id, order_id, line_item_id, variant_id, product_id, quantity, cost_micro, raw_cost_micro, parts, supplier, reason)
           values (?, ?, ?, ?, ?, ?, ?::numeric, ?::jsonb, ?::jsonb, ?, ?)
           on conflict (line_item_id) where deleted_at is null do nothing returning id`,
          [newId("costsn"), orderId, r.line_item_id, r.variant_id, r.product_id, Math.round(r.quantity), r.cost_micro === null ? null : String(r.cost_micro), r.cost_micro === null ? null : bn(r.cost_micro), r.parts ? JSON.stringify(r.parts) : null, r.supplier, r.reason]
        )
      )
      n += result.length
    }
    return n
  })
  return { status: "snapshotted", lines: written, unknown: rows.filter((r) => r.cost_micro === null).length }
}

export async function loadDeliveryRules(db: Db): Promise<DeliveryCostRule[]> {
  return rowsOf(await db.raw(`select area, option_id, cost_cents from delivery_cost_rule where deleted_at is null order by created_at`)).map((r) => ({ area: r.area ?? null, option_id: r.option_id ?? null, cost_cents: Number(r.cost_cents) }))
}

/** The delivery area name of an order: its booked window's ZIP matched to the delivery settings' areas. */
export async function areaOfOrder(db: Db, orderId: string): Promise<string | null> {
  try {
    const [hold] = rowsOf(await db.raw(`select zip from delivery_hold where order_id = ? and deleted_at is null and released_at is null limit 1`, [orderId]))
    if (!hold?.zip) return null
    const [setting] = rowsOf(await db.raw(`select data from delivery_setting where scope = 'global' and deleted_at is null limit 1`))
    const areas = (setting?.data?.areas ?? []) as Array<{ name: string; zips: string[] }>
    return areas.find((a) => a.zips.includes(hold.zip))?.name ?? null
  } catch {
    return null
  }
}

/**
 * Snapshots what delivering an order cost: a per-order override wins, else the most specific rule for its area and
 * shipping option, else "unknown". Written when the order ships or is delivered and kept after (a rule changed later
 * does not move it). An existing snapshot is only replaced by `force` (an override entered by staff).
 */
export async function snapshotDeliveryCost(db: Db, orderId: string, opts: { force?: boolean } = {}) {
  const [existing] = rowsOf(await db.raw(`select id, override_cents, snapshot_at, source from order_delivery_cost where order_id = ? and deleted_at is null`, [orderId]))
  // A recorded cost is kept; one that was "unknown" (no rule then) is looked at again, so a rule added later fills it in.
  if (existing?.snapshot_at && existing.source !== "none" && !opts.force) return { status: "kept" as const }
  const [method] = rowsOf(
    await db.raw(
      `select sm.shipping_option_id from order_shipping os join order_shipping_method sm on sm.id = os.shipping_method_id
        where os.order_id = ? and os.deleted_at is null order by os.version desc limit 1`,
      [orderId]
    )
  )
  const area = await areaOfOrder(db, orderId)
  const resolution = resolveDeliveryCost({
    override_cents: existing?.override_cents === null || existing?.override_cents === undefined ? null : Number(existing.override_cents),
    area,
    option_id: method?.shipping_option_id ?? null,
    rules: await loadDeliveryRules(db),
  })
  if (existing) {
    await db.raw(`update order_delivery_cost set cost_cents = ?, source = ?, area = ?, option_id = ?, snapshot_at = now(), updated_at = now() where id = ?`, [resolution.cost_cents, resolution.source, area, method?.shipping_option_id ?? null, existing.id])
  } else {
    await db.raw(`insert into order_delivery_cost (id, order_id, override_cents, cost_cents, source, area, option_id, snapshot_at) values (?, ?, null, ?, ?, ?, ?, now())`, [newId("ordlv"), orderId, resolution.cost_cents, resolution.source, area, method?.shipping_option_id ?? null])
  }
  return { status: "written" as const, resolution }
}
