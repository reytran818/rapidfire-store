import { type KnexLike, rowsOf } from "../inventory/ledger-store"
import { loadAverages, pgArray } from "./store"
import { loadCostFacts, loadMaterials } from "./snapshot"
import { type CostFacts, resolveSizeCost } from "./size-cost"
import { marginAt } from "./unit-cost"
import { microToCents } from "./micro"
import { unitMicro } from "./receipt"

type Db = KnexLike

// Reads for the staff cost screens. Staff only: nothing here is reachable from /store.

export type SizeCostRow = {
  variant_id: string
  product_id: string
  product_title: string
  product_handle: string
  product_status: string | null
  variant_title: string | null
  sku: string | null
  mode: "prepackaged" | "in_house"
  /** What a cart charges today (regular price or an active sale list), cents. */
  price_cents: number | null
  unit_cost_micro: number | null
  unit_cost_cents: number | null
  parts_cents: { bulk: number; materials: number; labour: number } | null
  profit_cents: number | null
  margin_percent: number | null
  cost_incomplete: boolean
  incomplete: string[]
  supplier: string | null
  items: Array<{ inventory_item_id: string; sku: string | null; required_quantity: number; unit_cost_micro: number | null; stock_unit: string | null }>
  profile: { bulk_inventory_item_id: string | null; bulk_half_grams_per_unit: number | null; labour_micro: number | null; materials: Array<{ material_id: string; quantity: number }> }
}

const PRICE_SQL = `
select v.id as variant_id, min(pr.amount)::float8 as amount
  from product_variant v
  left join product_variant_price_set ps on ps.variant_id = v.id and ps.deleted_at is null
  left join price pr on pr.price_set_id = ps.price_set_id and pr.deleted_at is null
       and pr.currency_code = 'usd' and pr.rules_count = 0 and (pr.min_quantity is null or pr.min_quantity <= 1)
       and (pr.price_list_id is null or exists (
         select 1 from price_list pl where pl.id = pr.price_list_id and pl.deleted_at is null
           and pl.status = 'active' and pl.type = 'sale' and coalesce(pl.rules_count, 0) = 0
           and (pl.starts_at is null or pl.starts_at <= now()) and (pl.ends_at is null or pl.ends_at > now())))
 where v.deleted_at is null and v.id = any(?::text[]) group by v.id`

export async function loadSizeCosts(db: Db, opts: { product_id?: string } = {}): Promise<SizeCostRow[]> {
  const variants = rowsOf(
    await db.raw(
      `select v.id as variant_id, v.title as variant_title, v.sku, p.id as product_id, p.title as product_title, p.handle, p.status
         from product_variant v join product p on p.id = v.product_id and p.deleted_at is null
        where v.deleted_at is null${opts.product_id ? " and p.id = ?" : ""} order by p.title, v.title`,
      opts.product_id ? [opts.product_id] : []
    )
  )
  if (variants.length === 0) return []
  const ids = variants.map((v) => v.variant_id as string)
  const facts = await loadCostFacts(db, ids)
  const prices = new Map(rowsOf(await db.raw(PRICE_SQL, [pgArray(ids)])).map((r) => [r.variant_id as string, r.amount === null ? null : Math.round(Number(r.amount) * 100)]))
  const itemIds = [...new Set([...facts.draws.values()].flat().map((d) => d.inventory_item_id))]
  const itemRows = itemIds.length ? rowsOf(await db.raw(`select id, sku, metadata ->> 'stock_unit' as stock_unit from inventory_item where id = any(?::text[]) and deleted_at is null`, [pgArray(itemIds)])) : []
  const itemInfo = new Map(itemRows.map((r) => [r.id as string, r]))
  return variants.map((v): SizeCostRow => {
    const cost = resolveSizeCost(v.variant_id, facts)
    const price = prices.get(v.variant_id) ?? null
    const margin = marginAt(price, cost.total_micro)
    const profile = facts.profiles.get(v.variant_id)
    return {
      variant_id: v.variant_id,
      product_id: v.product_id,
      product_title: v.product_title,
      product_handle: v.handle,
      product_status: v.status ?? null,
      variant_title: v.variant_title ?? null,
      sku: v.sku ?? null,
      mode: cost.mode,
      price_cents: price,
      unit_cost_micro: cost.total_micro,
      unit_cost_cents: cost.total_micro === null ? null : microToCents(cost.total_micro),
      parts_cents: cost.parts ? { bulk: microToCents(cost.parts.bulk_micro), materials: microToCents(cost.parts.materials_micro), labour: microToCents(cost.parts.labour_micro) } : null,
      profit_cents: margin.profit_cents,
      margin_percent: margin.margin_percent,
      cost_incomplete: cost.total_micro === null,
      incomplete: cost.incomplete,
      supplier: cost.supplier,
      items: (facts.draws.get(v.variant_id) ?? []).map((d) => ({
        inventory_item_id: d.inventory_item_id,
        sku: itemInfo.get(d.inventory_item_id)?.sku ?? null,
        required_quantity: d.required_quantity,
        unit_cost_micro: unitMicro(facts.averages.get(d.inventory_item_id) ?? null),
        stock_unit: itemInfo.get(d.inventory_item_id)?.stock_unit ?? null,
      })),
      profile: {
        bulk_inventory_item_id: profile?.bulk_inventory_item_id ?? null,
        bulk_half_grams_per_unit: profile?.bulk_half_grams_per_unit ?? null,
        labour_micro: profile?.labour_micro ?? null,
        materials: profile?.materials ?? [],
      },
    }
  })
}

export async function listMaterials(db: Db) {
  return [...(await loadMaterials(db)).values()].map((m) => ({ id: m.id, name: m.name, unit_micro: m.unit_micro, active: m.active }))
}

/** Half-gram (weight) pools staff can pick as the bulk a size is made from. */
export async function listBulkItems(db: Db) {
  const rows = rowsOf(await db.raw(`select i.id, i.sku, i.title from inventory_item i where i.deleted_at is null and i.metadata ->> 'stock_unit' = 'half_gram' order by i.sku`))
  const averages = await loadAverages(db, rows.map((r) => r.id))
  return rows.map((r) => ({ inventory_item_id: r.id as string, sku: r.sku as string | null, title: r.title as string | null, unit_cost_micro: unitMicro(averages.get(r.id) ?? null) }))
}

/** A receipts history for one item (newest first), staff only. */
export async function listReceipts(db: Db, inventoryItemId: string, limit = 25) {
  return rowsOf(
    await db.raw(
      `select id, kind, costed, units, total_micro::text as total_micro, supplier, import_id, production_id, actor_id, created_at, reverses_id
         from cost_receipt where inventory_item_id = ? order by created_at desc, id desc limit ?`,
      [inventoryItemId, limit]
    )
  ).map((r) => ({ ...r, total_micro: Number(r.total_micro) }))
}

export type { CostFacts }
