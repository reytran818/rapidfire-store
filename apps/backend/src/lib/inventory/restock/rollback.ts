import { formatStock } from "../weight"
import { MOVEMENT_REASONS, type MovementReason } from "../reasons"

// What an applied restock changed, per inventory item, in the order Apply wrote it.
export type AppliedChange = {
  cost?: { total_micro: number; costed_units: number; uncosted_units: number; supplier: string | null } | null
  stock_unit?: "half_gram" | null
  removal_reason?: string | null
  note?: string | null
  inventory_item_id: string
  location_id: string
  sku: string | null
  label: string | null
  rows: number[]
  /** Stocked quantity just before apply and what apply left. delta = after - before. */
  before: number
  after: number
  delta: number
}

export type CurrentStock = { stocked: number; reserved: number } | null

export type RollbackBlocker = MovementReason | "inferred_attribution"

export type RollbackItem =
  | { kind: "restore"; inventory_item_id: string; location_id: string; sku: string | null; label: string | null; from: number; to: number; adjustment: number }
  | { kind: "conflict"; inventory_item_id: string; location_id: string; sku: string | null; label: string | null; reason: string }

/**
 * Undoes an import without clobbering what happened since. Each item is put
 * back by reversing the import's own change (current - delta), which keeps
 * sales made in between. An item is left alone (reported as a conflict) when a
 * person or another import changed its stock after this import
 * (`laterEdits`: ledger reasons of those later rows), when it no longer exists,
 * or when the reversal would take stock below zero or below what open orders
 * hold.
 */
export function planRollback(
  changes: AppliedChange[],
  current: Map<string, CurrentStock>,
  laterEdits: Map<string, RollbackBlocker[]>
): RollbackItem[] {
  return changes.map((c): RollbackItem => {
    const common = {
      inventory_item_id: c.inventory_item_id,
      location_id: c.location_id,
      sku: c.sku,
      label: c.label,
    }
    const level = current.get(`${c.inventory_item_id}|${c.location_id}`) ?? null
    if (!level) return { kind: "conflict", ...common, reason: "The stock level no longer exists." }
    const later = laterEdits.get(`${c.inventory_item_id}|${c.location_id}`) ?? []
    if (later.length > 0) {
      if (later.includes("inferred_attribution")) {
        return { kind: "conflict", ...common, reason: "Stock is still settling or was changed; adjust by hand." }
      }
      if (later.includes("unattributed")) {
        return { kind: "conflict", ...common, reason: "Stock is still settling or was changed; try again in a minute or adjust by hand." }
      }
      const names = [...new Set(later.map((r) => r === "inferred_attribution" ? r : MOVEMENT_REASONS[r] ?? r))].join(", ")
      return { kind: "conflict", ...common, reason: `Stock was changed after the import (${names}); left as it is.` }
    }
    const to = level.stocked - c.delta
    if (to < 0) return { kind: "conflict", ...common, reason: `Undoing would leave ${formatStock(to, c.stock_unit)} in stock.` }
    if (c.delta > 0 && to < level.reserved) {
      return { kind: "conflict", ...common, reason: `Undoing would leave ${formatStock(to, c.stock_unit)} in stock, below the ${formatStock(level.reserved, c.stock_unit)} that open orders hold.` }
    }
    return { kind: "restore", ...common, from: level.stocked, to, adjustment: -c.delta }
  })
}

/**
 * Items that only make sense together (the bulk and the finished units of a "Make units" run) are undone all or
 * none: if any one is a conflict, the others are left alone too, so undoing never creates or destroys stock.
 */
export function allOrNothing(items: RollbackItem[]): RollbackItem[] {
  if (!items.some((i) => i.kind === "conflict")) return items
  return items.map((i): RollbackItem =>
    i.kind === "conflict"
      ? i
      : { kind: "conflict", inventory_item_id: i.inventory_item_id, location_id: i.location_id, sku: i.sku, label: i.label, reason: "Left as it is because the other half of this run could not be undone." }
  )
}
