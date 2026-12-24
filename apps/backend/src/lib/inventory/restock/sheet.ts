import { halfGrams } from "../weight"
import { SheetParseError, unguardFormula } from "../../lab-data/csv"
import { MAX_RESTOCK_ROWS, MAX_ROW_QUANTITY, type RestockMode, type RestockRow } from "./types"

type Cell = string | number | boolean | Date | null | undefined

// "count", "amount", "type" and "action" are deliberately NOT aliases: a supplier's "Type" column (Flower, Pre-roll) is not a
// mode, and "count" or "amount" may be any figure. `mode` is read only from a header that is exactly "mode" (see below).
const COLUMN_ALIASES: Record<string, "sku" | "handle" | "size" | "quantity" | "mode" | "unit" | "removal_reason" | "note" | "cost" | "cost_unit" | "supplier"> = {
  cost: "cost",
  unitcost: "cost",
  costprice: "cost",
  costunit: "cost_unit",
  costper: "cost_unit",
  supplier: "supplier",
  farm: "supplier",
  vendor: "supplier",
  unit: "unit",
  reason: "removal_reason",
  removalreason: "removal_reason",
  note: "note",
  sku: "sku",
  itemsku: "sku",
  variantsku: "sku",
  inventorysku: "sku",
  handle: "handle",
  slug: "handle",
  producthandle: "handle",
  size: "size",
  variant: "size",
  variantsize: "size",
  denomination: "size",
  option: "size",
  weight: "size",
  quantity: "quantity",
  qty: "quantity",
  stock: "quantity",
  units: "quantity",
  onhand: "quantity",
  newstock: "quantity",
}

const normaliseHeader = (value: Cell) =>
  String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")

function text(cell: Cell): string {
  if (cell === null || cell === undefined) return ""
  if (cell instanceof Date) return cell.toISOString()
  return unguardFormula(String(cell).trim())
}

export function parseMode(raw: string): RestockMode | null | "invalid" {
  const v = raw.trim().toLowerCase()
  if (!v) return null
  if (["set", "exact", "override", "replace", "count", "=", "overwrite"].includes(v)) return "set"
  if (["add", "receive", "received", "restock", "+", "plus", "increase"].includes(v)) return "add"
  if (v === "remove") return "remove"
  return "invalid"
}

/** Parses a quantity cell: "12", "12.0", "+5" (an add), "1,200". Returns the signed integer and whether a leading + was used. */
export function parseQuantity(cell: Cell): { value: number | null; plus: boolean; error?: string } {
  if (cell === null || cell === undefined || cell === "") return { value: null, plus: false }
  if (typeof cell === "number") {
    if (!Number.isFinite(cell)) return { value: null, plus: false, error: "Quantity is not a number." }
    if (!Number.isInteger(cell)) return { value: null, plus: false, error: `Quantity ${cell} is not a whole number.` }
    return { value: cell, plus: false }
  }
  const raw = String(cell).trim()
  if (!raw) return { value: null, plus: false }
  const plus = raw.startsWith("+")
  const cleaned = raw.replace(/^\+/, "").replace(/(?<=\d),(?=\d{3}\b)/g, "")
  if (!/^-?\d+(\.0+)?$/.test(cleaned)) {
    return { value: null, plus, error: `"${raw}" is not a whole number.` }
  }
  return { value: Number(cleaned.replace(/\.0+$/, "")), plus }
}

/**
 * Reads a grid (CSV or XLSX) into restock rows. The first non-empty row is the
 * header; columns may be in any order and under common names. Fully blank rows
 * are skipped, row numbers stay those of the spreadsheet.
 */
export function parseRestockGrid(grid: Cell[][]): { rows: RestockRow[]; columns: string[] } {
  const headerIndex = grid.findIndex((r) => r.some((c) => text(c) !== ""))
  if (headerIndex < 0) throw new SheetParseError("The file is empty.")
  const columns: Partial<Record<"sku" | "handle" | "size" | "quantity" | "mode" | "unit" | "removal_reason" | "note" | "cost" | "cost_unit" | "supplier", number>> = {}
  const headerText: Partial<Record<keyof typeof columns, string>> = {}
  grid[headerIndex].forEach((cell, i) => {
    const raw = String(cell ?? "").trim()
    const kind = raw.toLowerCase() === "mode" ? "mode" : COLUMN_ALIASES[normaliseHeader(cell)]
    if (!kind) return
    if (columns[kind] !== undefined) {
      // Two columns for one field: never pick one silently (an "On hand" figure before "Quantity" would be added on top of stock).
      throw new SheetParseError(`ambiguous columns: "${headerText[kind]}" and "${raw}" both mean ${kind}. Keep one of them (or rename it).`)
    }
    columns[kind] = i
    headerText[kind] = raw
  })
  if (columns.quantity === undefined) {
    throw new SheetParseError('The file needs a "quantity" column (or qty / stock / units).')
  }
  if (columns.sku === undefined && columns.handle === undefined) {
    throw new SheetParseError('The file needs a "sku" column or a "handle" column (with an optional "size").')
  }
  const rows: RestockRow[] = []
  for (let i = headerIndex + 1; i < grid.length; i++) {
    const line = grid[i]
    const at = (k: keyof typeof columns) => (columns[k] === undefined ? "" : text(line[columns[k] as number]))
    if (line.every((c) => text(c) === "")) continue
    if (rows.length >= MAX_RESTOCK_ROWS) {
      throw new SheetParseError(`The file has more than ${MAX_RESTOCK_ROWS} rows. Split it and upload in parts.`)
    }
    const errors: string[] = []
    const quantityText = at("quantity")
    const suffix = quantityText.match(/\s*(g|oz|lb)$/i)?.[1]?.toLowerCase()
    const unitText = at("unit").toLowerCase()
    const unit = ["unit", "units", "ct", "pack"].includes(unitText) ? "units" : unitText || suffix || null
    const amount = suffix ? quantityText.replace(/\s*(g|oz|lb)$/i, "") : quantityText
    let qty: ReturnType<typeof parseQuantity>
    if (unit && unit !== "units") {
      try {
        const count = halfGrams(amount, unit)
        if (suffix && at("unit") && suffix !== at("unit").toLowerCase()) throw new Error("The quantity suffix and unit column disagree.")
        qty = { value: count / ({ g: 2, oz: 56, lb: 896 }[unit] ?? 1), plus: quantityText.startsWith("+") }
      } catch (e) {
        qty = { value: null, plus: false, error: (e as Error).message }
      }
    } else qty = parseQuantity(columns.quantity === undefined ? null : line[columns.quantity])
    if (qty.error) errors.push(qty.error)
    if (qty.value !== null && Math.abs(qty.value) > MAX_ROW_QUANTITY) {
      errors.push(`Quantity ${qty.value} is above the ${MAX_ROW_QUANTITY} limit for one row.`)
    }
    if (at("note").length > 500) errors.push("Keep the note to 500 characters or fewer.")
    if (at("supplier").length > 120) errors.push("Keep the supplier name to 120 characters or fewer.")
    if (at("cost").length > 24) errors.push("The cost is too long.")
    let mode: RestockMode | null = null
    const modeText = at("mode")
    if (modeText) {
      const parsed = parseMode(modeText)
      if (parsed === "invalid") errors.push(`Mode "${modeText}" is not set, add or remove.`)
      else mode = parsed
    }
    if (qty.plus) {
      if (mode === "set" || mode === "remove") errors.push('A "+" quantity means add, but the mode says set or remove.')
      else mode = "add"
    }
    if (qty.value === null && !qty.error) errors.push("The quantity is empty.")
    rows.push({
      row: i + 1,
      sku: at("sku") || null,
      handle: at("handle").toLowerCase() || null,
      size: at("size") || null,
      quantity: qty.value,
      quantity_text: amount,
      unit,
      removal_reason: at("removal_reason") || null,
      note: at("note") || null,
      cost: at("cost") || null,
      cost_unit: at("cost_unit") || null,
      supplier: at("supplier") || null,
      mode,
      errors,
    })
  }
  if (rows.length === 0) throw new SheetParseError("The file has a header but no rows.")
  return { rows, columns: Object.keys(columns) }
}
