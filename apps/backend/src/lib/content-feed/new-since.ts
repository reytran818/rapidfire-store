// When a product is honestly "new": published AND first in stock, both recorded by the store itself.
// Pure: no Medusa, no database. A product's `created_at` is the import date for imported stock and the draft date for
// a listing-assistant draft, so it is never used for "new". `published_at` is stamped by the server on the first publish
// (lib/catalog/published-at.ts). `first_in_stock_at` comes from the stock ledger, and only when the ledger saw the
// product's whole life (it was created after the ledger started): older products have unknown history, and unknown is
// reported as null, never guessed.

export type StockMovement = {
  inventory_item_id: string
  reason: string
  stocked_before: number
  reserved_before: number
  stocked_after: number
  reserved_after: number
  created_at: string | Date
}

/**
 * Reasons that mean stock ARRIVED. Anything that only frees stock already counted (a canceled order, a released
 * reservation, a return, an undone restock file, a unit conversion) is not a new arrival.
 */
export const ARRIVAL_REASONS: readonly string[] = [
  "baseline",
  "level_created",
  "restock_import",
  "staff_edit",
  "converted_to_product",
  "unattributed",
  "mixed",
]

const availableOf = (stocked: number, reserved: number) => Math.max(0, stocked - reserved)

const timeOf = (value: string | Date): number => new Date(value).getTime()

/**
 * The first time the product's total available stock went from nothing to something because stock arrived.
 * `rows` are the ledger rows of ALL the product's inventory items at the warehouse. Null when the history is not
 * complete, or the product never had stock arrive.
 */
export function firstInStockAt(rows: readonly StockMovement[], options: { historyComplete: boolean }): string | null {
  if (!options.historyComplete) return null
  const ordered = [...rows].sort((a, b) => timeOf(a.created_at) - timeOf(b.created_at))
  const available = new Map<string, number>()
  for (const row of ordered) {
    const before = [...available.values()].reduce((sum, n) => sum + n, 0)
    available.set(row.inventory_item_id, availableOf(row.stocked_after, row.reserved_after))
    const after = [...available.values()].reduce((sum, n) => sum + n, 0)
    if (before <= 0 && after > 0 && ARRIVAL_REASONS.includes(row.reason)) {
      return new Date(row.created_at).toISOString()
    }
  }
  return null
}

const validIso = (value: unknown): string | null =>
  typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null

export type NewSince = { new_since: string | null; history_complete: boolean }

/**
 * The ledger saw the product's whole stock life only when the product was created after the ledger's first row and was not
 * on sale before that: an imported product carries its listing date from the old shop, which is older than its row here.
 */
export function historyComplete(
  createdAt: string | Date | null | undefined,
  ledgerStart: string | Date | null | undefined,
  publishedAt: unknown
): boolean {
  const created = createdAt ? timeOf(createdAt) : Number.NaN
  const ledger = ledgerStart ? timeOf(ledgerStart) : Number.NaN
  const published = validIso(publishedAt)
  return Number.isFinite(created) && Number.isFinite(ledger) && created > ledger && !(published && timeOf(published) < created)
}

/**
 * `new_since`: the later of the publish date and the first-in-stock date, only when the ledger started before the
 * product existed (so its whole stock life is on record). Otherwise null: the store cannot prove it is new.
 */
export function newSince(input: {
  createdAt: string | Date | null | undefined
  publishedAt: unknown
  firstInStockAt: string | null
  ledgerStart: string | Date | null | undefined
}): NewSince {
  const complete = historyComplete(input.createdAt, input.ledgerStart, input.publishedAt)
  const published = validIso(input.publishedAt)
  const stocked = validIso(input.firstInStockAt)
  if (!complete || !published || !stocked) return { new_since: null, history_complete: complete }
  return { new_since: Date.parse(published) >= Date.parse(stocked) ? published : stocked, history_complete: true }
}
