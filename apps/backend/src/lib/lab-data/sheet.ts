import { SheetParseError, unguardFormula } from "./csv"
import { LAB_FIELDS, type LabField } from "./types"

export const KEY_COLUMNS = ["handle", "legacy_id", "sku"] as const
export type KeyColumn = (typeof KEY_COLUMNS)[number]

// Shown in the template so people can find the row; ignored on upload.
export const READONLY_COLUMNS = [
  "product_title",
  "category",
  "expected_unit",
  "effects_source",
] as const

export const TEMPLATE_COLUMNS: string[] = [
  ...KEY_COLUMNS,
  ...READONLY_COLUMNS,
  ...LAB_FIELDS,
]

export const MAX_IMPORT_ROWS = 5000

const ALIASES: Record<string, string> = {
  product_handle: "handle",
  slug: "handle",
  id: "legacy_id",
  legacy: "legacy_id",
  legacyid: "legacy_id",
  variant_sku: "sku",
  title: "product_title",
  product: "product_title",
  product_name: "product_title",
  name: "product_title",
  categories: "category",
  unit: "potency_unit",
  potency: "potency_unit",
  thc: "thc_percentage",
  thc_percent: "thc_percentage",
  thc_pct: "thc_percentage",
  cbd: "cbd_percentage",
  cbd_percent: "cbd_percentage",
  cbd_pct: "cbd_percentage",
  total_cannabinoids: "total_cannabinoids_percentage",
  total_cannabinoids_percent: "total_cannabinoids_percentage",
  total_cannabinoids_pct: "total_cannabinoids_percentage",
  thc_mg: "thc_mg_per_unit",
  cbd_mg: "cbd_mg_per_unit",
  strain: "strain_type",
  effect: "effects",
  terpene: "terpenes",
  lab: "lab_name",
  lab_date: "lab_tested_at",
  test_date: "lab_tested_at",
  tested_at: "lab_tested_at",
  tested_on: "lab_tested_at",
  date_tested: "lab_tested_at",
  batch: "lab_batch_id",
  batch_id: "lab_batch_id",
  coa: "coa_url",
  coa_link: "coa_url",
  coa_pdf: "coa_url",
}

export function canonicalHeader(raw: unknown): string | null {
  if (raw === null || raw === undefined) {
    return null
  }
  const slug = String(raw)
    .normalize("NFKC")
    .replace(/^﻿/, "")
    .toLowerCase()
    .trim()
    .replace(/%/g, " percent ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
  if (!slug) {
    return null
  }
  const aliased = ALIASES[slug] ?? slug
  const known = new Set<string>([...KEY_COLUMNS, ...READONLY_COLUMNS, ...LAB_FIELDS])
  return known.has(aliased) ? aliased : slug
}

export type SheetRow = {
  // Row number as shown in Excel (the header is the first row).
  row: number
  key: Record<KeyColumn, string>
  input: Partial<Record<LabField, unknown>>
}

export type ParsedSheet = {
  rows: SheetRow[]
  // Columns that were not recognised and are ignored.
  ignored_columns: string[]
  // Lab columns present in the file.
  lab_columns: LabField[]
}

export type GridCell = string | number | boolean | Date | null | undefined

function isBlank(cell: GridCell): boolean {
  return (
    cell === null ||
    cell === undefined ||
    (typeof cell === "string" && cell.trim() === "")
  )
}

function dateCell(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

function keyText(cell: GridCell): string {
  if (isBlank(cell)) {
    return ""
  }
  if (cell instanceof Date) {
    return cell.toISOString()
  }
  return unguardFormula(String(cell).trim())
}

// Turns a grid (from CSV or a worksheet) into keyed rows. Throws on anything
// that makes the whole file unusable; per-row problems are reported later.
export function parseSheet(grid: GridCell[][]): ParsedSheet {
  const headerIndex = grid.findIndex((row) => row.some((cell) => !isBlank(cell)))
  if (headerIndex === -1) {
    throw new SheetParseError("The file is empty.")
  }
  const headerRow = grid[headerIndex]
  const columns: Array<string | null> = headerRow.map(canonicalHeader)

  const seen = new Set<string>()
  for (const column of columns) {
    if (!column) {
      continue
    }
    if (seen.has(column)) {
      throw new SheetParseError(`The column "${column}" appears more than once.`)
    }
    seen.add(column)
  }

  const keyPresent = KEY_COLUMNS.filter((key) => seen.has(key))
  if (keyPresent.length === 0) {
    throw new SheetParseError(
      "No identifying column found. The file needs at least one of: handle, legacy_id, sku."
    )
  }
  const labColumns = LAB_FIELDS.filter((field) => seen.has(field))
  if (labColumns.length === 0) {
    throw new SheetParseError(
      `No lab data columns found. Expected some of: ${LAB_FIELDS.join(", ")}.`
    )
  }
  const known = new Set<string>([...KEY_COLUMNS, ...READONLY_COLUMNS, ...LAB_FIELDS])
  const ignored = columns.flatMap((column, index) => {
    if (column && !known.has(column)) {
      return [String(headerRow[index]).trim()]
    }
    return []
  })

  const dataRows = grid.slice(headerIndex + 1)

  const rows: SheetRow[] = []
  dataRows.forEach((cells, offset) => {
    if (cells.every(isBlank)) {
      return
    }
    const key = { handle: "", legacy_id: "", sku: "" } as Record<KeyColumn, string>
    const input: Partial<Record<LabField, unknown>> = {}
    columns.forEach((column, index) => {
      if (!column) {
        return
      }
      const cell = cells[index]
      if ((KEY_COLUMNS as readonly string[]).includes(column)) {
        key[column as KeyColumn] = keyText(cell)
      } else if ((LAB_FIELDS as string[]).includes(column)) {
        if (isBlank(cell)) {
          return
        }
        input[column as LabField] =
          typeof cell === "string"
            ? unguardFormula(cell.trim())
            : cell instanceof Date
              ? dateCell(cell)
              : cell
      }
    })
    rows.push({ row: headerIndex + offset + 2, key, input })
  })

  if (rows.length === 0) {
    throw new SheetParseError("The file has a header but no data rows.")
  }
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new SheetParseError(`The file has ${rows.length} rows (limit ${MAX_IMPORT_ROWS}). Split it into smaller files.`)
  }
  return { rows, ignored_columns: ignored, lab_columns: labColumns }
}
