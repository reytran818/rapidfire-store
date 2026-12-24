import { CostInputError } from "../../costing/micro"
import { receiptCost } from "../../costing/receipt"
import { halfGrams, formatStock } from "../weight"
import { REMOVAL_REASONS } from "./removal"
import type {
  CatalogIndex,
  IndexItem,
  IndexVariant,
  MatchedRow,
  MatchVia,
  PlannedItem,
  RestockMode,
  RestockPlan,
  RestockRow,
} from "./types"

// Pure matching and planning. The catalog index is loaded from Medusa by
// catalog-index.ts; nothing here touches the database.

const WORD_SIZES: Record<string, string> = {
  eighth: "0.125",
  "1/8": "0.125",
  "3.5g": "0.125",
  "3.5": "0.125",
  quarter: "0.25",
  "1/4": "0.25",
  "7g": "0.25",
  half: "0.5",
  "1/2": "0.5",
  "14g": "0.5",
  ounce: "1",
  oz: "1",
  "28g": "1",
}

/** A comparable form of a size: "1/8", "3.5g", "0.125oz" and "0.125" all give "0.125". */
export function normaliseSize(value: string | null | undefined): string | null {
  if (!value) return null
  let v = value.toLowerCase().replace(/\s+/g, "").replace(/ounces?/g, "oz")
  if (!v) return null
  if (WORD_SIZES[v]) return WORD_SIZES[v]
  v = v.replace(/(oz|units?|ct|pk|pack|x)$/g, "")
  if (WORD_SIZES[v]) return WORD_SIZES[v]
  if (/^\d+(\.\d+)?$/.test(v)) return String(Number(v))
  return v
}

const lower = (s: string | null | undefined) => (s ?? "").trim().toLowerCase()

type Lookups = {
  byItemSku: Map<string, IndexItem>
  byVariantSku: Map<string, Array<{ item: IndexItem; variant: IndexVariant }>>
  byHandle: Map<string, Array<{ item: IndexItem; variant: IndexVariant }>>
}

export function buildLookups(index: CatalogIndex): Lookups {
  const byItemSku = new Map<string, IndexItem>()
  const byVariantSku = new Map<string, Array<{ item: IndexItem; variant: IndexVariant }>>()
  const byHandle = new Map<string, Array<{ item: IndexItem; variant: IndexVariant }>>()
  for (const item of index.items) {
    if (item.sku) byItemSku.set(lower(item.sku), item)
    for (const variant of item.variants) {
      if (variant.variant_sku) {
        const key = lower(variant.variant_sku)
        byVariantSku.set(key, [...(byVariantSku.get(key) ?? []), { item, variant }])
      }
      const handle = lower(variant.product_handle)
      byHandle.set(handle, [...(byHandle.get(handle) ?? []), { item, variant }])
    }
  }
  return { byItemSku, byVariantSku, byHandle }
}

type Resolved = { item: IndexItem; factor: number; via: MatchVia; variant: IndexVariant | null }

/** Finds the inventory item and the unit factor a row addresses, or an error. */
function resolveRow(row: RestockRow, lookups: Lookups): Resolved | { error: string } {
  if (row.sku) {
    const key = lower(row.sku)
    // The inventory item's own SKU: the quantity is in inventory units.
    const item = lookups.byItemSku.get(key)
    if (item) return { item, factor: 1, via: "item_sku", variant: null }
    const hits = lookups.byVariantSku.get(key)
    if (hits?.length) {
      const items = new Set(hits.map((h) => h.item.inventory_item_id))
      if (items.size > 1) return { error: `SKU ${row.sku} belongs to a size made of several inventory items; use the inventory item SKUs.` }
      const hit = hits[0]
      // A variant that consumes N inventory units: the quantity is in variants.
      return { item: hit.item, factor: hit.variant.required_quantity, via: "variant_sku", variant: hit.variant }
    }
    if (!row.handle) return { error: `No product or inventory item has the SKU ${row.sku}.` }
  }
  if (row.handle) {
    const entries = lookups.byHandle.get(lower(row.handle))
    if (!entries?.length) return { error: `No product with the handle ${row.handle}.` }
    if (row.size) {
      const wanted = normaliseSize(row.size)
      const found = entries.filter(({ variant }) => {
        const keys = [normaliseSize(variant.variant_title), normaliseSize(variant.denomination)]
        return keys.includes(wanted)
      })
      if (found.length === 0) {
        const sizes = entries.map((e) => e.variant.variant_title).filter(Boolean).join(", ")
        return { error: `${row.handle} has no size "${row.size}" (sizes: ${sizes || "none"}).` }
      }
      if (found.length > 1) return { error: `The size "${row.size}" of ${row.handle} is ambiguous.` }
      return { item: found[0].item, factor: found[0].variant.required_quantity, via: "handle_size", variant: found[0].variant }
    }
    const items = new Map(entries.map((e) => [e.item.inventory_item_id, e.item]))
    if (items.size > 1) {
      return { error: `${row.handle} has several sizes with their own stock; add a size or use the SKU.` }
    }
    // One inventory item (a single size, or a shared pool): the quantity is in inventory units.
    return { item: [...items.values()][0], factor: 1, via: "handle", variant: null }
  }
  return { error: "The row has neither a SKU nor a handle." }
}

/**
 * Matches rows and plans the change. `defaultMode` applies to rows without
 * their own. Rows touching the same item are checked against each other: any
 * number of "add" rows combine, a "set" row must be the only row for its item.
 */
export function planRestock(rows: RestockRow[], index: CatalogIndex, defaultMode: RestockMode): RestockPlan {
  const lookups = buildLookups(index)
  const matched: MatchedRow[] = rows.map((row) => {
    const mode = row.mode ?? defaultMode
    const base: MatchedRow = {
      row: row.row,
      input: { sku: row.sku, handle: row.handle, size: row.size, quantity: row.quantity, mode, unit: row.unit, removal_reason: row.removal_reason, note: row.note, cost: row.cost ?? null, cost_unit: row.cost_unit ?? null, supplier: row.supplier ?? null },
      status: "ok",
      errors: [...row.errors],
      warnings: [],
      inventory_item_id: null,
      sku: null,
      label: null,
      via: null,
      factor: 1,
      delta: null,
      before: null,
      after: null,
      reserved: null,
    }
    if (row.errors.length > 0 || row.quantity === null) return fail(base)
    const resolved = resolveRow(row, lookups)
    if ("error" in resolved) {
      base.errors.push(resolved.error)
      return fail(base)
    }
    const { item, via, variant } = resolved
    let factor = resolved.factor
    let quantity = row.quantity
    base.stock_unit = item.stock_unit
    if (item.stock_unit === "half_gram" && !row.unit) {
      base.errors.push("Flower stock needs a g, oz or lb unit, as a suffix or a unit column. Raw half-gram counts are not accepted.")
      return fail(base)
    }
    if ((row.unit && row.unit !== "units") || item.stock_unit === "half_gram") {
      if (item.stock_unit !== "half_gram") {
        base.errors.push("This pool is counted in units; g, oz and lb apply only to half-gram pools.")
        return fail(base)
      }
      try {
        quantity = halfGrams(row.quantity_text ?? String(row.quantity), row.unit ?? "g")
        factor = 1
      } catch (e) {
        base.errors.push((e as Error).message)
        return fail(base)
      }
    }
    if (quantity < 0 || !Number.isSafeInteger(quantity) || quantity > 100_000) {
      base.errors.push(item.stock_unit === "half_gram"
        ? `Enter a nonnegative weight, up to ${formatStock(100_000, item.stock_unit)}. To take stock out, use remove with a reason.`
        : "Enter a nonnegative whole-unit amount, up to 100,000 inventory units. To take stock out, use remove with a reason.")
      return fail(base)
    }
    if (mode === "remove") {
      if (!row.removal_reason || !Object.prototype.hasOwnProperty.call(REMOVAL_REASONS, row.removal_reason)) base.errors.push("Choose a removal reason.")
      if (row.removal_reason === "converted_to_product" && !row.server_built) base.errors.push("That reason is only used by Make units. Choose another removal reason.")
      if (row.removal_reason === "other" && !row.note?.trim()) base.errors.push("A note is required for other.")
      if (base.errors.length) return fail(base)
    }
    base.inventory_item_id = item.inventory_item_id
    base.sku = item.sku
    base.via = via
    base.factor = factor
    base.label = labelOf(item, variant)
    if (item.stocked === null) {
      base.errors.push("This item has no stock level at the stock location.")
      return fail(base)
    }
    base.before = item.stocked
    base.reserved = item.reserved ?? 0
    if (mode === "set") {
      if (factor !== 1) {
        base.errors.push(
          `Setting an exact count by a size that uses ${factor} shared units is ambiguous. Use the shared stock SKU${item.sku ? ` (${item.sku})` : ""} or the product handle without a size, or use add.`
        )
        return fail(base)
      }
      if (quantity < 0) {
        base.errors.push("An exact count cannot be negative.")
        return fail(base)
      }
      base.after = quantity
      base.delta = quantity - item.stocked
    } else {
      base.delta = quantity * factor * (mode === "remove" ? -1 : 1)
      base.after = item.stocked + base.delta
      if (factor !== 1 && mode !== "remove") {
        base.warnings.push(`${row.quantity} x ${factor} shared units = ${base.delta} added to the shared stock.`)
      }
    }
    return withRowCost(base, row, item.stock_unit ?? null, factor, mode)
  })

  // Cross-row checks per item.
  const perItem = new Map<string, MatchedRow[]>()
  for (const m of matched) {
    if (m.status === "error" || !m.inventory_item_id) continue
    perItem.set(m.inventory_item_id, [...(perItem.get(m.inventory_item_id) ?? []), m])
  }
  const items: PlannedItem[] = []
  for (const [itemId, list] of perItem) {
    const removals = list.filter((m) => m.input.mode === "remove")
    if (removals.length && (removals.length !== list.length || new Set(list.map((m) => `${m.input.removal_reason}|${m.input.note ?? ""}`)).size > 1)) {
      for (const m of list) {
        m.errors.push("Use separate imports for receiving and removal, or different removal reasons and notes on the same item.")
        fail(m)
      }
      continue
    }
    const sets = list.filter((m) => m.input.mode === "set")
    if (sets.length > 0 && list.length > 1) {
      for (const m of list) {
        m.errors.push(
          `Rows ${list.map((x) => x.row).join(", ")} all change ${m.sku ?? "this item"}; an exact count must be the only row for its item.`
        )
        fail(m)
      }
      continue
    }
    const before = list[0].before as number
    const delta = list.reduce((sum, m) => sum + (m.delta ?? 0), 0)
    const after = before + delta
    const reserved = list[0].reserved ?? 0
    if (removals.length && after < reserved) {
      for (const m of list) {
        m.errors.push(`Only ${formatStock(Math.max(0, before - reserved), m.stock_unit)} can be removed now; open-order stock is reserved.`)
        fail(m)
      }
      continue
    }
    if (after < 0) {
      for (const m of list) {
        m.errors.push(`This would leave ${formatStock(after, m.stock_unit)} in stock (it has ${formatStock(before, m.stock_unit)}). Stock cannot go below zero.`)
        fail(m)
      }
      continue
    }
    for (const m of list) {
      m.after = list.length > 1 ? after : m.after
      if (after < reserved) m.warnings.push(`After this, stock (${formatStock(after, m.stock_unit)}) is below what open orders reserved (${formatStock(reserved, m.stock_unit)}).`)
      if (delta === 0) m.status = "unchanged"
    }
    if (list.length > 1) {
      for (const m of list) m.warnings.push(`${list.length} rows change this item together (${formatStock(before, m.stock_unit)} -> ${formatStock(after, m.stock_unit)}).`)
    }
    if (delta !== 0) {
      items.push({
        cost: itemCost(list, removals.length > 0, delta),
        inventory_item_id: itemId,
        stock_unit: list[0].stock_unit,
        removal_reason: removals[0]?.input.removal_reason,
        // Receiving rows combine into one movement. Preserve each selected
        // note with its spreadsheet row instead of silently choosing one.
        note: list.length > 1 && !removals.length
          ? list.filter((m) => m.input.note).map((m) => `Row ${m.row}: ${m.input.note}`).join("\n") || null
          : list[0].input.note,
        sku: list[0].sku,
        label: list[0].label,
        rows: list.map((m) => m.row),
        before,
        after,
        delta,
        reserved,
      })
    }
  }
  // Rows of a "set" that changes nothing.
  for (const m of matched) {
    if (m.status === "ok" && m.delta === 0) m.status = "unchanged"
  }
  const counts = {
    rows: matched.length,
    ok: matched.filter((m) => m.status === "ok").length,
    unchanged: matched.filter((m) => m.status === "unchanged").length,
    errors: matched.filter((m) => m.status === "error").length,
    items: items.length,
    units_added: items.filter((i) => i.delta > 0).reduce((s, i) => s + i.delta, 0),
    units_removed: items.filter((i) => i.delta < 0).reduce((s, i) => s - i.delta, 0),
  }
  return { rows: matched, items, counts }
}

/** Works out the cost of a receiving row exactly, or says why it cannot be used. Never guesses a missing cost. */
function withRowCost(base: MatchedRow, row: RestockRow, stockUnit: "half_gram" | null, factor: number, mode: RestockMode): MatchedRow {
  const supplier = row.supplier?.trim() || null
  if (row.cost_total_micro != null && mode === "add" && (base.delta ?? 0) > 0) {
    base.cost = { total_micro: row.cost_total_micro, cost_unit: "unit", entered: "made in house", supplier }
    return base
  }
  const enteredCost = row.cost?.trim() || ""
  if (!enteredCost) {
    if (row.cost_unit?.trim() && !(stockUnit === "half_gram")) base.warnings.push("A cost unit was given without a cost; it was ignored.")
    return base
  }
  if (mode === "remove") {
    base.errors.push("A cost applies only when receiving stock, not to a removal.")
    return fail(base)
  }
  const delta = base.delta ?? 0
  if (delta <= 0) {
    base.warnings.push("The cost was ignored because this row does not add stock.")
    return base
  }
  try {
    const result = receiptCost({ cost: enteredCost, cost_unit: row.cost_unit, units: delta, stock_unit: stockUnit, factor, row_unit: row.unit })
    base.cost = { total_micro: result.total_micro, cost_unit: result.cost_unit, entered: enteredCost, supplier }
  } catch (e) {
    if (!(e instanceof CostInputError)) throw e
    base.errors.push(e.message)
    return fail(base)
  }
  return base
}

/** The cost an item's receiving rows bring: costed units and their total, plus units that arrived with no cost. */
function itemCost(list: MatchedRow[], removal: boolean, delta: number): PlannedItem["cost"] {
  if (removal || delta <= 0) return null
  const adds = list.filter((m) => (m.delta ?? 0) > 0)
  const costed = adds.filter((m) => m.cost)
  const suppliers = [...new Set(adds.map((m) => m.cost?.supplier ?? m.input.supplier?.trim() ?? "").filter(Boolean))]
  return {
    total_micro: costed.reduce((sum, m) => sum + (m.cost?.total_micro ?? 0), 0),
    costed_units: costed.reduce((sum, m) => sum + (m.delta ?? 0), 0),
    uncosted_units: adds.filter((m) => !m.cost).reduce((sum, m) => sum + (m.delta ?? 0), 0),
    supplier: suppliers.length ? suppliers.join("; ").slice(0, 200) : null,
  }
}

function fail(m: MatchedRow): MatchedRow {
  m.status = "error"
  return m
}

function labelOf(item: IndexItem, variant: IndexVariant | null): string {
  const product = variant ?? item.variants[0]
  if (!product) return item.title ?? item.sku ?? item.inventory_item_id
  const pool = item.variants.length > 1
  return pool ? `${product.product_title} (shared stock)` : `${product.product_title}${product.variant_title ? ` - ${product.variant_title}` : ""}`
}
