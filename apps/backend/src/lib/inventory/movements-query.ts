import { z } from "@medusajs/framework/zod"
import { type KnexLike, rowsOf, toMovementRow } from "./ledger-store"
import { MOVEMENT_REASON_KEYS, MOVEMENT_REASONS } from "./reasons"
import { pgArray } from "./settle"

// Read side of the movement ledger for the admin pages and widgets.

export const MovementsQuerySchema = z.object({
  inventory_item_id: z.string().trim().max(80).optional(),
  // All inventory items of this product (a pooled product has one, others one per size).
  product_id: z.string().trim().max(80).optional(),
  location_id: z.string().trim().max(80).optional(),
  reason: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []))
    .pipe(z.array(z.enum(MOVEMENT_REASON_KEYS as [string, ...string[]])).max(20)),
  order_id: z.string().trim().max(80).optional(),
  import_id: z.string().trim().max(80).optional(),
  actor_id: z.string().trim().max(80).optional(),
  q: z.string().trim().max(120).optional(),
  from: z.string().trim().max(40).optional(),
  to: z.string().trim().max(40).optional(),
  // Starting-point rows are bookkeeping; hidden unless asked for.
  hide_baseline: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

export type MovementsQuery = z.infer<typeof MovementsQuerySchema>

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`)
}

export function buildMovementsWhere(q: MovementsQuery): { sql: string; bindings: unknown[] } {
  const where: string[] = ["1 = 1"]
  const bindings: unknown[] = []
  if (q.inventory_item_id) {
    where.push("m.inventory_item_id = ?")
    bindings.push(q.inventory_item_id)
  }
  if (q.product_id) {
    where.push(`m.inventory_item_id in (
      select pvii.inventory_item_id from product_variant_inventory_item pvii
        join product_variant v on v.id = pvii.variant_id and v.deleted_at is null
       where v.product_id = ? and pvii.deleted_at is null)`)
    bindings.push(q.product_id)
  }
  if (q.location_id) {
    where.push("m.location_id = ?")
    bindings.push(q.location_id)
  }
  if (q.reason.length) {
    where.push("m.reason = any(?::text[])")
    bindings.push(pgArray(q.reason))
  } else if (q.hide_baseline) {
    where.push("m.reason not in ('baseline')")
  }
  if (q.order_id) {
    where.push("m.order_id = ?")
    bindings.push(q.order_id)
  }
  if (q.import_id) {
    where.push("m.import_id = ?")
    bindings.push(q.import_id)
  }
  if (q.actor_id) {
    where.push("m.actor_id = ?")
    bindings.push(q.actor_id)
  }
  if (q.q) {
    where.push("(m.sku ilike ? escape '\\' or m.item_title ilike ? escape '\\')")
    const like = `%${escapeLike(q.q)}%`
    bindings.push(like, like)
  }
  if (q.from && !Number.isNaN(Date.parse(q.from))) {
    where.push("m.created_at >= ?::timestamptz")
    bindings.push(q.from)
  }
  if (q.to && !Number.isNaN(Date.parse(q.to))) {
    where.push("m.created_at < ?::timestamptz")
    bindings.push(q.to)
  }
  return { sql: where.join(" and "), bindings }
}

export type MovementView = ReturnType<typeof toMovementRow> & {
  unit?: "g" | "unit"
  delta_stocked: number
  delta_reserved: number
  reason_label: string
  products: Array<{ id: string; title: string; handle: string }>
  order_display_id: string | null
  actor: string | null
}

export async function listMovements(db: KnexLike, q: MovementsQuery) {
  const { sql, bindings } = buildMovementsWhere(q)
  const [{ total }] = rowsOf(
    await db.raw(`select count(*)::int as total from inventory_movement m where ${sql}`, bindings)
  ) as Array<{ total: number }>
  const raw = rowsOf(
    await db.raw(
      `select m.id, m.inventory_item_id, m.location_id, m.sku, m.item_title, m.reason, m.source,
              m.stocked_before, m.stocked_after, m.reserved_before, m.reserved_after,
              m.actor_id, m.order_id, m.import_id, m.ref, m.note, m.metadata, m.created_at,
              ii.metadata ->> 'stock_unit' as stock_unit,
              ii.metadata ->> 'stock_conversion_factor' as conversion_factor,
              m.created_at < (ii.metadata ->> 'stock_converted_at')::timestamptz as before_conversion
         from inventory_movement m
         left join inventory_item ii on ii.id = m.inventory_item_id
        where ${sql}
        order by m.created_at desc, m.id desc
        limit ? offset ?`,
      [...bindings, q.limit, q.offset]
    )
  )
  const rows = raw.map((entry) => {
    const row = toMovementRow(entry)
    if (entry.stock_unit !== "half_gram") return { ...row, unit: "unit" as const }
    // Old immutable rows retain their original unit. Normalize them at read time;
    // a conversion itself changes units, not the amount physically held.
    const old = entry.before_conversion === true
    const factor = Number(entry.conversion_factor ?? 1)
    const beforeFactor = row.reason === "unit_conversion" || old ? factor : 1
    const afterFactor = row.reason === "unit_conversion" ? 1 : old ? factor : 1
    return { ...row, unit: "g" as const, stocked_before: row.stocked_before * beforeFactor / 2, stocked_after: row.stocked_after * afterFactor / 2, reserved_before: row.reserved_before * beforeFactor / 2, reserved_after: row.reserved_after * afterFactor / 2 }
  })

  const itemIds = [...new Set(rows.map((r) => r.inventory_item_id))]
  const orderIds = [...new Set(rows.map((r) => r.order_id).filter((v): v is string => !!v))]
  const actorIds = [...new Set(rows.map((r) => r.actor_id).filter((v): v is string => !!v))]

  const products = itemIds.length
    ? rowsOf(
        await db.raw(
          `select distinct pvii.inventory_item_id, p.id, p.title, p.handle
             from product_variant_inventory_item pvii
             join product_variant v on v.id = pvii.variant_id and v.deleted_at is null
             join product p on p.id = v.product_id and p.deleted_at is null
            where pvii.deleted_at is null and pvii.inventory_item_id = any(?::text[])`,
          [pgArray(itemIds)]
        )
      )
    : []
  const orders = orderIds.length
    ? rowsOf(await db.raw(`select id, display_id, custom_display_id from "order" where id = any(?::text[])`, [pgArray(orderIds)]))
    : []
  const actors = actorIds.length
    ? rowsOf(await db.raw(`select id, email from "user" where id = any(?::text[])`, [pgArray(actorIds)]))
    : []

  const productsByItem = new Map<string, MovementView["products"]>()
  for (const p of products) {
    const list = productsByItem.get(p.inventory_item_id) ?? []
    list.push({ id: p.id, title: p.title, handle: p.handle })
    productsByItem.set(p.inventory_item_id, list)
  }
  const orderLabel = new Map(orders.map((o) => [o.id as string, String(o.custom_display_id ?? o.display_id)]))
  const actorLabel = new Map(actors.map((a) => [a.id as string, (a.email as string) ?? a.id]))

  const views: MovementView[] = rows.map((r) => ({
    ...r,
    delta_stocked: r.stocked_after - r.stocked_before,
    delta_reserved: r.reserved_after - r.reserved_before,
    reason_label: MOVEMENT_REASONS[r.reason] ?? r.reason,
    products: productsByItem.get(r.inventory_item_id) ?? [],
    order_display_id: r.order_id ? (orderLabel.get(r.order_id) ?? null) : null,
    actor: r.actor_id ? (actorLabel.get(r.actor_id) ?? r.actor_id) : null,
  }))
  return { movements: views, count: total, offset: q.offset, limit: q.limit }
}
