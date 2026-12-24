import { quantityBasis } from "./quantities"
import { formatRate, wholeDays } from "./engine"
import type { ForecastItem } from "./types"

// The "buying list": items to order, grouped by supplier (brand unless a
// supplier name is set), with the quantity staff settled on.

export const CSV_COLUMNS = [
  "Supplier",
  "Brand",
  "Product",
  "Item",
  "SKU",
  "Unit",
  "Order qty",
  "Suggested qty",
  "Pack size",
  "Available",
  "Incoming",
  "Weekly rate",
  "Days of cover",
  "Lead time (days)",
  "Confidence",
  "Reason",
  "Removed (not sales)",
  "Available (lb, receiving only)",
  "Suggested (lb, receiving only)",
  "Waiting for restock (per product, first row only)",
] as const

// A cell that starts with one of these can run as a formula in Excel or Sheets:
// = + - @, a space, tab, CR or LF (some apps skip leading whitespace before
// reading the formula), and the full-width forms of = + - @.
const FORMULA_START = /^[=+\-@ \t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/
// A plain negative number ("-5", "-2.5") is data, not a formula.
const PLAIN_NEGATIVE = /^-(?:\d+(?:\.\d+)?|\.\d+)$/

/**
 * Quotes every cell and neutralises spreadsheet formulas: a cell starting with
 * = + - @, a space, tab, CR or LF, or a full-width ＝ ＋ － ＠ gets a leading
 * apostrophe, so a product title can never run as a formula in Excel or
 * Sheets. Plain negative numbers are left alone.
 */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value)
  if (FORMULA_START.test(text) && !PLAIN_NEGATIVE.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export type BuyingLine = { item: ForecastItem; quantity: number }

/**
 * Lines with a quantity above zero: the suggestion, or the staff override when
 * one is given (an override of 0 drops the line; an override can add an item
 * the forecast did not suggest).
 */
export function buyingLines(items: ForecastItem[], overrides: Record<string, number> = {}): BuyingLine[] {
  const lines: BuyingLine[] = []
  for (const item of items) {
    const override = overrides[item.inventory_item_id]
    const quantity = override !== undefined ? Math.max(0, item.unit_label === "g" ? Math.floor(override * 2) / 2 : Math.floor(override)) : item.needs_reorder ? item.suggested_qty : 0
    if (quantity > 0) lines.push({ item, quantity })
  }
  return lines.sort(
    (a, b) =>
      a.item.supplier.localeCompare(b.item.supplier) ||
      a.item.product_title.localeCompare(b.item.product_title) ||
      a.item.item_title.localeCompare(b.item.item_title)
  )
}

/** Staff-only cost columns of the buying list (costs.view): what the item cost on average and what this order should cost. */
export const COST_COLUMNS = ["Average cost per ordering unit ($)", "Last supplier", "Estimated order cost ($)"] as const

/** Average micro-cents per INVENTORY unit and the last supplier, by inventory item id. */
export type ItemCosts = ReadonlyMap<string, { unit_micro: number | null; last_supplier: string | null }>

/** Cost of one ordering unit (a gram or a unit) in micro-cents, or null when it cannot be stated honestly. */
export function orderingUnitMicro(item: QuantityItemLike, perInventoryUnitMicro: number | null): number | null {
  if (perInventoryUnitMicro === null) return null
  if (item.unit_label === "g") return perInventoryUnitMicro * 2
  const { unit, factor } = quantityBasis(item)
  return unit === "units" && factor === 1 && item.unit_label !== "g" ? perInventoryUnitMicro : null
}
type QuantityItemLike = { inventory_item_id: string; unit_label: string; quantity_compatibility?: string }

const dollars4 = (micro: number) => (micro / 100_000_000).toFixed(4).replace(/0{1,2}$/, "")

/**
 * `waiting` is live back-in-stock requests per product id (counts only). The count is per PRODUCT while rows are per inventory
 * item, so it is written on the first row of each product only: summing the column never counts a request twice. A product it
 * does not list shows a blank cell.
 */
export function buyingListCsv(lines: BuyingLine[], costs?: ItemCosts, waiting: Record<string, number> = {}): string {
  const columns: readonly string[] = costs ? [...CSV_COLUMNS, ...COST_COLUMNS] : CSV_COLUMNS
  const rows: string[] = [columns.map(csvCell).join(",")]
  let supplier: string | null = null
  let supplierTotals: Record<string, number> = {}
  const flush = () => {
    if (supplier !== null) {
      for (const [unit, total] of Object.entries(supplierTotals)) rows.push([supplier, "", `Total for ${supplier}`, "", "", unit, total].map(csvCell).join(","))
    }
  }
  const counted = new Set<string>()
  const waitingCell = (productId: string) => {
    if (counted.has(productId)) return ""
    counted.add(productId)
    return waiting[productId] ?? ""
  }
  for (const { item, quantity } of lines) {
    if (item.supplier !== supplier) {
      flush()
      supplier = item.supplier
      supplierTotals = {}
    }
    const { unit, factor } = quantityBasis(item)
    supplierTotals[unit] = (supplierTotals[unit] ?? 0) + quantity * factor
    rows.push(
      [
        item.supplier,
        item.brand ?? "",
        item.product_title,
        item.item_title,
        item.sku ?? "",
        item.unit_label,
        quantity,
        item.suggested_qty,
        item.pack_size ?? "",
        item.available,
        item.incoming,
        item.weekly_rate === null ? "" : formatRate(item.weekly_rate),
        wholeDays(item.days_of_cover) ?? "",
        item.lead_time_days,
        item.confidence,
        item.reason,
        item.removed_quantity ?? 0,
        item.unit_label === "g" && item.available >= 448 ? item.available / 448 : "",
        item.unit_label === "g" && item.suggested_qty >= 448 ? item.suggested_qty / 448 : "",
        waitingCell(item.product_id),
        ...(costs ? costCells(item, quantity, costs) : []),
      ]
        .map(csvCell)
        .join(",")
    )
  }
  flush()
  return rows.join("\r\n") + "\r\n"
}

function costCells(item: QuantityItemLike, quantity: number, costs: ItemCosts): Array<string | number> {
  const entry = costs.get(item.inventory_item_id)
  const unit = entry ? orderingUnitMicro(item, entry.unit_micro) : null
  if (unit === null) return ["cost unknown", entry?.last_supplier ?? "", ""]
  return [dollars4(unit), entry?.last_supplier ?? "", ((unit * quantity) / 100_000_000).toFixed(2)]
}
