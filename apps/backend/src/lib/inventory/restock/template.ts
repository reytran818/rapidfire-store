import { toCsv } from "../../lab-data/csv"
import type { CatalogIndex } from "./types"

export const TEMPLATE_HEADER = ["sku", "handle", "size", "product", "current_stock", "reserved", "available", "quantity", "mode", "unit", "reason", "note", "cost", "cost_unit", "supplier"]

/**
 * One row per inventory item that has stock at the location: its own SKU as the key
 * (so a shared pool is one row, counted in pool units), the current numbers for
 * reference, and an empty "quantity" for the person to fill in. Leave "mode" empty to
 * use the mode chosen at upload.
 */
export function buildStockTemplate(index: CatalogIndex): string {
  const rows = index.items
    .filter((i) => i.stocked !== null)
    .map((i) => {
      const first = i.variants[0]
      const pooled = i.variants.length > 1
      const divisor = i.stock_unit === "half_gram" ? 2 : 1
      const stocked = (i.stocked ?? 0) / divisor
      const reserved = (i.reserved ?? 0) / divisor
      return [
        i.sku ?? "",
        first?.product_handle ?? "",
        pooled ? "" : (first?.variant_title ?? ""),
        first ? `${first.product_title}${pooled ? i.stock_unit === "half_gram" ? " (shared stock, grams)" : " (shared stock, counted in the smallest size)" : ""}` : (i.title ?? ""),
        stocked,
        reserved,
        stocked - reserved,
        "",
        "",
        i.stock_unit === "half_gram" ? "g" : "",
        "",
        "",
        "",
        i.stock_unit === "half_gram" ? "lb" : "",
        "",
      ] as Array<string | number>
    })
    .sort((a, b) => String(a[3]).localeCompare(String(b[3])))
  return toCsv([TEMPLATE_HEADER, ...rows])
}
