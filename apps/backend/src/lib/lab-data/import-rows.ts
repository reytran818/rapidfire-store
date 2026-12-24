import { isPlaceholderZero } from "./completeness"
import { buildChanges } from "./diff"
import { matchProduct, buildProductIndex, type ProductRecord } from "./match"
import { detectProductKind } from "./product-kind"
import type { KeyColumn, SheetRow } from "./sheet"
import type { FieldChange, Issue, LabField, LabPatch } from "./types"
import { validateLabInput } from "./validate"

export type RowStatus = "ready" | "no_change" | "error" | "unmatched"

export type PreviewRow = {
  row: number
  key: Record<KeyColumn, string>
  status: RowStatus
  match: {
    product_id: string
    handle: string
    title: string
    category: string
    by: KeyColumn
    has_profile: boolean
    // True when the stored 0% THC is the old import's "unknown", not a result.
    placeholder_potency: boolean
  } | null
  // Raw cells as uploaded; Apply re-validates these, never the browser's copy.
  input: Partial<Record<LabField, unknown>>
  patch: LabPatch
  changes: FieldChange[]
  errors: Issue[]
  warnings: Issue[]
}

export type ImportCounts = {
  total: number
  ready: number
  no_change: number
  with_errors: number
  unmatched: number
  with_warnings: number
}

export function evaluateRows(
  rows: SheetRow[],
  products: ProductRecord[],
  now: Date = new Date()
): PreviewRow[] {
  const index = buildProductIndex(products)
  const claimed = new Map<string, number>()
  return rows.map((sheetRow): PreviewRow => {
    const base = {
      row: sheetRow.row,
      key: sheetRow.key,
      input: sheetRow.input,
      patch: {} as LabPatch,
      changes: [] as FieldChange[],
      errors: [] as Issue[],
      warnings: [] as Issue[],
      match: null,
    }
    const match = matchProduct(sheetRow.key, index)
    if (match.status === "unmatched") {
      return {
        ...base,
        status: "unmatched",
        errors: [{ field: "row", code: "unmatched", message: match.message }],
      }
    }
    if (match.status === "error") {
      return {
        ...base,
        status: "error",
        errors: [{ field: "row", code: match.code, message: match.message }],
      }
    }

    const product = match.product
    const summary = {
      product_id: product.id,
      handle: product.handle,
      title: product.title,
      category: product.categories.join(", "),
      by: match.by,
      has_profile: product.profile_id !== null,
      placeholder_potency: isPlaceholderZero({ ...product.state, ...product.meta }),
    }
    const errors: Issue[] = []
    const warnings: Issue[] = [...match.notes]

    const earlier = claimed.get(product.id)
    if (earlier !== undefined) {
      errors.push({
        field: "row",
        code: "duplicate_product",
        message: `Row ${earlier} already updates this product. Keep one row per product.`,
      })
    } else {
      claimed.set(product.id, sheetRow.row)
    }

    const result = validateLabInput(sheetRow.input, {
      kind: detectProductKind({
        categories: product.categories,
        productType: product.product_type,
      }),
      current: product.state,
      now,
    })
    errors.push(...result.errors)
    warnings.push(...result.warnings)
    const changes = buildChanges(product.state, result.patch)
    if (result.patch.effects !== undefined && product.meta.effects_source === "ai_suggested" && !changes.some((c) => c.field === "effects")) {
      changes.push({ field: "effects", before: product.state.effects, after: result.patch.effects ?? [], action: result.patch.effects === null ? "clear" : "set" })
    }

    const status: RowStatus =
      errors.length > 0 ? "error" : changes.length === 0 ? "no_change" : "ready"
    return {
      ...base,
      match: summary,
      status,
      patch: result.patch,
      changes,
      errors,
      warnings,
    }
  })
}

export function summariseRows(rows: PreviewRow[]): ImportCounts {
  return {
    total: rows.length,
    ready: rows.filter((r) => r.status === "ready").length,
    no_change: rows.filter((r) => r.status === "no_change").length,
    with_errors: rows.filter((r) => r.status === "error").length,
    unmatched: rows.filter((r) => r.status === "unmatched").length,
    with_warnings: rows.filter((r) => r.warnings.length > 0).length,
  }
}
