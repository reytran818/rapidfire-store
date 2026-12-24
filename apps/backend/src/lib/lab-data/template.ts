import { isPlaceholderZero } from "./completeness"
import { toCsv, type CsvCell } from "./csv"
import type { ProductRecord } from "./match"
import { detectProductKind } from "./product-kind"
import { TEMPLATE_COLUMNS } from "./sheet"
import { LAB_FIELDS, type LabField, type LabState } from "./types"

export function cellFor(
  field: LabField,
  state: LabState,
  meta: ProductRecord["meta"]
): CsvCell {
  const value = state[field]
  if (Array.isArray(value)) {
    return value.join("; ")
  }
  if (value === null || value === undefined) {
    return ""
  }
  // The old import wrote 0 for "unknown". Exporting it would make staff think
  // a lab confirmed it, and re-uploading a blank changes nothing.
  if (
    value === 0 &&
    (field === "thc_percentage" || field === "thc_mg_per_unit" || field === "thc_mg_total") &&
    isPlaceholderZero({ ...state, ...meta })
  ) {
    return ""
  }
  return value as string | number
}

// One row per product. Key columns and the read-only title / category are
// always filled so staff can find the row; lab columns are empty unless
// `prefill` is set, in which case they hold what is stored today.
export function buildTemplateRows(
  products: ProductRecord[],
  options: { prefill: boolean }
): CsvCell[][] {
  const rows: CsvCell[][] = [TEMPLATE_COLUMNS]
  for (const product of products) {
    const kind = detectProductKind({
      categories: product.categories,
      productType: product.product_type,
    }).kind
    const base: Record<string, CsvCell> = {
      effects_source: options.prefill ? product.meta.effects_source ?? (Array.isArray(product.state.effects) && product.state.effects.length ? "staff" : "") : "",
      handle: product.handle,
      legacy_id: product.legacy_id ?? "",
      sku: product.skus[0] ?? "",
      product_title: product.title,
      category: product.categories.join(", "),
      expected_unit: kind === "percent" || kind === "mg" ? kind : "",
    }
    for (const field of LAB_FIELDS) {
      base[field] = options.prefill ? cellFor(field, product.state, product.meta) : ""
    }
    rows.push(TEMPLATE_COLUMNS.map((column) => base[column] ?? ""))
  }
  return rows
}

export function buildTemplateCsv(
  products: ProductRecord[],
  options: { prefill: boolean }
): string {
  return toCsv(buildTemplateRows(products, options))
}
