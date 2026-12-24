import { isCertificateBackedLab } from "../../../../lib/catalog-health/rules"
import { computeCompleteness, type Completeness } from "../../../../lib/lab-data/completeness"
import { detectProductKind } from "../../../../lib/lab-data/product-kind"
import type { LoadedProduct } from "../../../../workflows/lab-data/load-products"
import type { SerializedProduct } from "../helpers"

export type ProductFilter = {
  q?: string
  category?: string
  missing?: "thc" | "effects" | "terpenes" | "coa"
  // A Medusa product status, or "all". Unset = no status filter on the list.
  status?: string
}

// Product ids that have an applied certificate reading (see appliedCoaProductIds).
export type AppliedCoa = ReadonlySet<string>

// The status the summary covers: published unless a status (or "all") is asked for.
export function summaryStatus(status: string | undefined): string {
  return status ?? "published"
}

export function inStatus(product: Pick<LoadedProduct, "status">, status: string | undefined): boolean {
  return !status || status === "all" || product.status === status
}

// Completeness of one loaded product, without building the whole serialised row.
// `coa` is the same certificate rule the agents quote (isCertificateBackedLab: isCoaBacked plus a potency number), not "there is a link".
export function completenessOf(product: LoadedProduct, appliedCoa: AppliedCoa): Completeness {
  const kind = detectProductKind({ categories: product.categories, productType: product.product_type })
  const coaBacked = isCertificateBackedLab({ ...product.state, ...product.meta }, appliedCoa.has(product.id))
  return computeCompleteness({ ...product.state, ...product.meta }, kind, { coaBacked })
}

function matches(product: LoadedProduct, completeness: Completeness, filter: ProductFilter): boolean {
  const q = filter.q?.toLowerCase()
  const category = filter.category?.toLowerCase()
  if (!inStatus(product, filter.status)) {
    return false
  }
  if (category) {
    const hit =
      product.category_ids.some((id) => id.toLowerCase() === category) ||
      product.category_handles.some((h) => h.toLowerCase() === category) ||
      product.categories.some((n) => n.toLowerCase() === category)
    if (!hit) {
      return false
    }
  }
  if (filter.missing) {
    // Merch and accessories never need lab data.
    if (!completeness.applicable || !completeness.missing.includes(filter.missing)) {
      return false
    }
  }
  if (q) {
    const haystack = [
      product.title,
      product.handle,
      product.legacy_id ?? "",
      product.product_type ?? "",
      ...product.skus,
      ...product.categories,
    ]
      .join("\n")
      .toLowerCase()
    if (!haystack.includes(q)) {
      return false
    }
  }
  return true
}

const byTitle = (a: { title: string; handle: string }, b: { title: string; handle: string }) =>
  a.title.localeCompare(b.title) || a.handle.localeCompare(b.handle)

// Filters and sorts loaded products BEFORE they are serialised, so a page of 50 serialises 50 products.
export function filterLoaded(products: LoadedProduct[], filter: ProductFilter, appliedCoa: AppliedCoa): LoadedProduct[] {
  return products.filter((p) => matches(p, completenessOf(p, appliedCoa), filter)).sort(byTitle)
}

export function filterProducts(
  rows: SerializedProduct[],
  products: LoadedProduct[],
  filter: ProductFilter
): SerializedProduct[] {
  const byId = new Map(products.map((p) => [p.id, p]))
  return rows.filter((row) => matches(byId.get(row.product_id)!, row.completeness, filter)).sort(byTitle)
}

export function summariseCompleteness(list: Completeness[]) {
  const applicable = list.filter((c) => c.applicable)
  const missing = (key: "thc" | "effects" | "terpenes" | "coa") =>
    applicable.filter((c) => c.missing.includes(key)).length
  return {
    total: list.length,
    applicable: applicable.length,
    complete: applicable.filter((c) => c.score === 100).length,
    ai_suggested_effects: applicable.filter((c) => c.effects_ai_suggested).length,
    missing_thc: missing("thc"),
    missing_effects: missing("effects"),
    missing_terpenes: missing("terpenes"),
    missing_coa: missing("coa"),
  }
}

export function summarise(rows: SerializedProduct[]) {
  return summariseCompleteness(rows.map((r) => r.completeness))
}
