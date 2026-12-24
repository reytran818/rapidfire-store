import { MedusaError } from "@medusajs/framework/utils"
import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { snapshotDeliveryCost } from "./snapshot"
import { bn, newId } from "./store"

// Every write the staff cost routes make. Routes parse and authorize; the SQL lives here (route handlers never
// dispatch SQL themselves). All money arrives already converted to micro-cents or cents by the validators.

type Db = KnexLike

const money = (value: number | null) => ({ plain: value === null ? null : String(value), raw: value === null ? null : bn(value) })

// --- packaging materials ----------------------------------------------------------------------------------------

export async function insertMaterial(db: Db, input: { name: string; cost_micro: number | null; active: boolean }) {
  const id = newId("costmat")
  const m = money(input.cost_micro)
  await db.raw(`insert into cost_material (id, name, unit_micro, raw_unit_micro, active) values (?, ?, ?::numeric, ?::jsonb, ?)`, [id, input.name, m.plain, m.raw, input.active])
  return id
}

export async function updateMaterial(db: Db, id: string, patch: { name?: string; active?: boolean; cost_micro?: number | null }) {
  const sets: string[] = []
  const args: unknown[] = []
  if (patch.name !== undefined) { sets.push("name = ?"); args.push(patch.name) }
  if (patch.active !== undefined) { sets.push("active = ?"); args.push(patch.active) }
  if (patch.cost_micro !== undefined) {
    const m = money(patch.cost_micro)
    sets.push("unit_micro = ?::numeric", "raw_unit_micro = ?::jsonb")
    args.push(m.plain, m.raw)
  }
  if (sets.length === 0) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Nothing to change.")
  const updated = rowsOf(await db.raw(`update cost_material set ${sets.join(", ")}, updated_at = now() where id = ? and deleted_at is null returning id`, [...args, id]))
  if (updated.length === 0) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Material not found.")
}

export async function removeMaterial(db: Db, id: string) {
  await db.raw(`update cost_material set deleted_at = now(), updated_at = now() where id = ? and deleted_at is null`, [id])
}

// --- how a size is made -----------------------------------------------------------------------------------------

export type SizeProfileInput = {
  mode: "prepackaged" | "in_house"
  bulk_inventory_item_id: string | null
  bulk_half_grams_per_unit: number | null
  labour_micro: number | null
  materials: Array<{ material_id: string; quantity: number }>
}

/** Validates the references and saves the profile of one size. Returns the product id (to reload its sizes). */
export async function saveSizeProfile(db: Db, variantId: string, input: SizeProfileInput): Promise<string> {
  const [variant] = rowsOf(await db.raw(`select id, product_id from product_variant where id = ? and deleted_at is null`, [variantId]))
  if (!variant) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Size not found.")
  if (input.materials.length) {
    const known = new Set(rowsOf(await db.raw(`select id from cost_material where deleted_at is null`)).map((r) => r.id))
    if (input.materials.some((m) => !known.has(m.material_id))) throw new MedusaError(MedusaError.Types.INVALID_DATA, "A chosen packaging material no longer exists.")
  }
  if (input.bulk_inventory_item_id) {
    const [bulk] = rowsOf(await db.raw(`select id from inventory_item where id = ? and deleted_at is null and metadata ->> 'stock_unit' = 'half_gram'`, [input.bulk_inventory_item_id]))
    if (!bulk) throw new MedusaError(MedusaError.Types.INVALID_DATA, "The bulk item must be a flower pool counted by weight.")
    const weighted = rowsOf(
      await db.raw(
        `select 1 from product_variant_inventory_item pvii join inventory_item i on i.id = pvii.inventory_item_id
          where pvii.variant_id = ? and pvii.deleted_at is null and i.metadata ->> 'stock_unit' = 'half_gram' limit 1`,
        [variantId]
      )
    )
    if (weighted.length > 0) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "This size is sold from a weight pool, which already draws its grams from the bulk cost. Leave the bulk item empty and choose the materials.")
    }
  }
  const labour = money(input.labour_micro)
  await db.raw(
    `insert into cost_size_profile (id, variant_id, mode, bulk_inventory_item_id, bulk_half_grams_per_unit, labour_micro, raw_labour_micro, materials)
       values (?, ?, ?, ?, ?, ?::numeric, ?::jsonb, ?::jsonb)
     on conflict (variant_id) where deleted_at is null do update set mode = excluded.mode, bulk_inventory_item_id = excluded.bulk_inventory_item_id,
       bulk_half_grams_per_unit = excluded.bulk_half_grams_per_unit, labour_micro = excluded.labour_micro, raw_labour_micro = excluded.raw_labour_micro,
       materials = excluded.materials, updated_at = now()`,
    [newId("costsp"), variantId, input.mode, input.bulk_inventory_item_id, input.bulk_half_grams_per_unit, labour.plain, labour.raw, JSON.stringify(input.materials)]
  )
  return variant.product_id as string
}

// --- delivery cost ----------------------------------------------------------------------------------------------

export async function saveDeliveryRule(db: Db, input: { area: string | null; option_id: string | null; cost_cents: number }) {
  const same = rowsOf(await db.raw(`select id from delivery_cost_rule where deleted_at is null and area is not distinct from ? and option_id is not distinct from ?`, [input.area, input.option_id]))
  if (same.length > 0) {
    await db.raw(`update delivery_cost_rule set cost_cents = ?, updated_at = now() where id = ?`, [input.cost_cents, same[0].id])
    return
  }
  if (rowsOf(await db.raw(`select count(*)::int as n from delivery_cost_rule where deleted_at is null`))[0].n >= 200) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Too many delivery cost rules.")
  }
  await db.raw(`insert into delivery_cost_rule (id, area, option_id, cost_cents) values (?, ?, ?, ?)`, [newId("dlvcr"), input.area, input.option_id, input.cost_cents])
}

export async function removeDeliveryRule(db: Db, id: string) {
  await db.raw(`update delivery_cost_rule set deleted_at = now(), updated_at = now() where id = ? and deleted_at is null`, [id])
}

/** Sets (or clears, with null) the actual delivery cost of one order and re-resolves it. */
export async function setDeliveryOverride(db: Db, orderId: string, overrideCents: number | null, actorId: string | null) {
  const [order] = rowsOf(await db.raw(`select id from "order" where id = ? and deleted_at is null`, [orderId]))
  if (!order) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Order not found.")
  const [existing] = rowsOf(await db.raw(`select id from order_delivery_cost where order_id = ? and deleted_at is null`, [orderId]))
  if (existing) {
    await db.raw(`update order_delivery_cost set override_cents = ?, actor_id = ?, updated_at = now() where id = ?`, [overrideCents, actorId, existing.id])
  } else {
    await db.raw(`insert into order_delivery_cost (id, order_id, override_cents, actor_id) values (?, ?, ?, ?)`, [newId("ordlv"), orderId, overrideCents, actorId])
  }
  const result = await snapshotDeliveryCost(db, orderId, { force: true })
  return result.status === "written" ? result.resolution : null
}

// --- running costs ----------------------------------------------------------------------------------------------

export type OperatingInput = {
  kind: "va" | "other"
  name: string
  basis: string
  amount: number
  hours_per_week: number | null
  start_date: string
  end_date: string | null
  note: string | null
}

export async function insertOperating(db: Db, input: OperatingInput) {
  const id = newId("opcost")
  await db.raw(
    `insert into operating_cost (id, kind, name, basis, amount, raw_amount, hours_per_week, start_date, end_date, note) values (?, ?, ?, ?, ?::numeric, ?::jsonb, ?, ?, ?, ?)`,
    [id, input.kind, input.name, input.basis, String(input.amount), bn(input.amount), input.hours_per_week, input.start_date, input.end_date, input.note]
  )
  return id
}

export async function replaceOperating(db: Db, id: string, input: OperatingInput) {
  await db.raw(
    `update operating_cost set kind = ?, name = ?, basis = ?, amount = ?::numeric, raw_amount = ?::jsonb, hours_per_week = ?, start_date = ?, end_date = ?, note = ?, updated_at = now() where id = ?`,
    [input.kind, input.name, input.basis, String(input.amount), bn(input.amount), input.hours_per_week, input.start_date, input.end_date, input.note, id]
  )
}

export async function removeOperating(db: Db, id: string) {
  await db.raw(`update operating_cost set deleted_at = now(), updated_at = now() where id = ?`, [id])
}

export async function operatingKind(db: Db, id: string): Promise<"va" | "other" | null> {
  const [row] = rowsOf(await db.raw(`select kind from operating_cost where id = ? and deleted_at is null`, [id]))
  return row ? (row.kind as "va" | "other") : null
}
