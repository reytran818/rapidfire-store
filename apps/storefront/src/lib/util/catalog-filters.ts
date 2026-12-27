import { shopHistoryState } from "./shop-history"
import { catalogFeelings, feelingLabel } from "./feelings"
import type { CatalogItem } from "@lib/data/catalog"
import { strainLabel } from "./strain"

export type SortKey = "newest" | "thc_desc" | "price_asc" | "price_desc" | "name"

export const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "price_asc", label: "Lowest price first" },
  { value: "price_desc", label: "Highest price first" },
  { value: "name", label: "Name: A to Z" },
  { value: "thc_desc", label: "Potency: high to low" },
]

export type FacetKey =
  | "feeling"
  | "strain"
  | "category"
  | "tier"
  | "format"
  | "brand"
  | "potency"

/**
 * Curated lists reachable from the home carousels and tabs. No low-stock view: stock and scarcity are not
 * shown to shoppers as a hook (docs/product-marketing-context.md section 5).
 */
export type ViewKey = "sale" | "new"

export const VIEWS: Record<ViewKey, { title: string; subtitle: string }> = {
  sale: { title: "Sale", subtitle: "" },
  new: { title: "New", subtitle: "Recently added and in stock." },
}

export const isViewKey = (value: string | null): value is ViewKey => value === "sale" || value === "new"

export const matchesView = (item: CatalogItem, view: ViewKey | "") => {
  switch (view) {
    case "sale":
      return item.onSale
    case "new":
      return item.isNew
    default:
      return true
  }
}

/**
 * Potency groups, only ever built from real lab data (`thc`). The cut points
 * are a storefront convention for browsing, not a claim about a product.
 */
export const POTENCY_BANDS = [
  { value: "low", label: "Low (under 15%)", min: 0, max: 15 },
  { value: "medium", label: "Medium (15-20%)", min: 15, max: 20 },
  { value: "high", label: "High (20-25%)", min: 20, max: 25 },
  { value: "very-high", label: "Very high (25%+)", min: 25, max: Infinity },
] as const

export const potencyBand = (thc: number | null): string | null => {
  if (thc === null) return null
  return POTENCY_BANDS.find((b) => thc >= b.min && thc < b.max)?.value ?? null
}

export type Filters = {
  q: string
  sort: SortKey
  view: ViewKey | ""
  /** Lowest/highest price in major units; null = unbounded. */
  minPrice: number | null
  maxPrice: number | null
  inStock: boolean
} & Record<FacetKey, string[]>

export const FACET_KEYS: FacetKey[] = [
  "feeling",
  "strain",
  "category",
  "tier",
  "format",
  "brand",
  "potency",
]

export const emptyFilters = (sort: SortKey = "newest"): Filters => ({
  q: "",
  view: "",
  sort,
  minPrice: null,
  maxPrice: null,
  inStock: false,
  feeling: [],
  strain: [],
  category: [],
  tier: [],
  format: [],
  brand: [],
  potency: [],
})

const facetValues = (item: CatalogItem, key: FacetKey): string[] => {
  switch (key) {
    case "feeling":
      return catalogFeelings(item.feelings)
    case "strain":
      return item.strain ? [item.strain] : []
    case "category":
      return item.category ? [item.category.handle] : []
    case "tier":
      return item.tier ? [item.tier] : []
    case "format":
      return item.format ? [item.format] : []
    case "brand":
      return item.brands.map((b) => b.slug)
    case "potency": {
      const band = potencyBand(item.thc)
      return band ? [band] : []
    }
  }
}

/** Pairs of value and label for a facet on one item (brands can be several). */
const facetLabels = (
  item: CatalogItem,
  key: FacetKey
): { value: string; label: string }[] => {
  switch (key) {
    case "feeling":
      return catalogFeelings(item.feelings).map((value) => ({ value, label: feelingLabel(value) }))
    case "strain":
      // The label the filter shows (the server builds the options): "Indica", not the raw value.
      return item.strain ? [{ value: item.strain, label: strainLabel(item.strain) }] : []
    case "category":
      return item.category
        ? [{ value: item.category.handle, label: item.category.name }]
        : []
    case "tier":
      return item.tier && item.tierLabel
        ? [{ value: item.tier, label: item.tierLabel }]
        : []
    case "format":
      return item.format && item.formatLabel
        ? [{ value: item.format, label: item.formatLabel }]
        : []
    case "brand":
      return item.brands.map((b) => ({ value: b.slug, label: b.name }))
    case "potency": {
      const band = potencyBand(item.thc)
      const meta = POTENCY_BANDS.find((b) => b.value === band)
      return band && meta ? [{ value: band, label: meta.label }] : []
    }
  }
}

export const parseFilters = (params: URLSearchParams): Filters => {
  const list = (key: string) =>
    (params.get(key) ?? "").split(",").filter(Boolean)
  const num = (key: string) => {
    const raw = params.get(key)
    if (raw === null || raw === "") return null
    const n = Number(raw)
    return Number.isFinite(n) && n >= 0 ? n : null
  }
  const sort = params.get("sort") as SortKey | null
  return {
    q: params.get("q") ?? "",
    view: isViewKey(params.get("view")) ? (params.get("view") as ViewKey) : "",
    sort: SORT_OPTIONS.some((o) => o.value === sort) ? (sort as SortKey) : "newest",
    minPrice: num("min"),
    maxPrice: num("max"),
    inStock: params.get("stock") === "1",
    feeling: catalogFeelings(list("feeling")),
    strain: list("strain"),
    category: list("category"),
    tier: list("tier"),
    format: list("format"),
    brand: list("brand"),
    potency: list("potency"),
  }
}

export const serializeFilters = (filters: Filters): string => {
  const params = new URLSearchParams()
  if (filters.q.trim()) params.set("q", filters.q.trim())
  if (filters.sort !== "newest") params.set("sort", filters.sort)
  if (filters.view) params.set("view", filters.view)
  if (filters.minPrice !== null) params.set("min", String(filters.minPrice))
  if (filters.maxPrice !== null) params.set("max", String(filters.maxPrice))
  if (filters.inStock) params.set("stock", "1")
  FACET_KEYS.forEach((key) => {
    if (filters[key].length) params.set(key, filters[key].join(","))
  })
  return params.toString()
}

/** Number of active filters (sort does not count, as in the reference). */
export const countFilters = (filters: Filters, offered = FACET_KEYS): number =>
  offered.reduce((n, key) => n + filters[key].length, 0) +
  (filters.view ? 1 : 0) +
  (filters.inStock ? 1 : 0) +
  (filters.minPrice !== null || filters.maxPrice !== null ? 1 : 0)

/**
 * Text search over everything a shopper might type: name, brand, tier, strain
 * type, product type, subcategory, lineage and category. Every word must hit
 * some field (AND), matching anywhere inside it.
 */
export const searchText = (item: CatalogItem): string => {
  const known = searchTexts.get(item)
  if (known !== undefined) return known
  const text = buildSearchText(item)
  searchTexts.set(item, text)
  return text
}

// Items come from one shared index, and a facet pass asks every item again, so the text is built once per item.
const searchTexts = new WeakMap<CatalogItem, string>()

const buildSearchText = (item: CatalogItem): string =>
  [
    item.title,
    ...item.brands.map((b) => b.name),
    item.tierLabel,
    item.tier,
    item.strain,
    item.productType,
    item.formatLabel,
    item.lineage,
    item.category?.name,
    item.onSale ? "sale deal" : null,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()

export const matchesQuery = (item: CatalogItem, q: string) => {
  const needle = q.trim().toLowerCase()
  if (!needle) return true
  const haystack = searchText(item)
  return needle.split(/\s+/).every((word) => haystack.includes(word))
}

const matchesPrice = (item: CatalogItem, filters: Filters) => {
  if (filters.minPrice === null && filters.maxPrice === null) return true
  // Lowest-priced size, as in the original store.
  const price = item.minPrice
  if (price === null) return false
  if (filters.minPrice !== null && price < filters.minPrice) return false
  if (filters.maxPrice !== null && price > filters.maxPrice) return false
  return true
}

/** Apply every filter except (optionally) one facet, used for facet counts. */
export const applyFilters = (
  items: CatalogItem[],
  filters: Filters,
  skip?: FacetKey
) =>
  items.filter((item) => {
    if (!matchesQuery(item, filters.q)) return false
    if (!matchesView(item, filters.view)) return false
    if (filters.inStock && item.soldOut) return false
    if (!matchesPrice(item, filters)) return false
    return FACET_KEYS.every((key) => {
      if (key === skip) return true
      const selected = filters[key]
      if (selected.length === 0) return true
      return facetValues(item, key).some((v) => selected.includes(v))
    })
  })

export type FacetOption = { value: string; label: string; count: number }

export const buildFacet = (
  items: CatalogItem[],
  filters: Filters,
  key: FacetKey,
  order?: string[]
): FacetOption[] => {
  const scoped = applyFilters(items, filters, key)
  const counts = new Map<string, FacetOption>()

  // Seed with every value present in the full list so selected options with
  // zero matches remain visible and toggleable.
  items.forEach((item) => {
    facetLabels(item, key).forEach(({ value, label }) => {
      if (!counts.has(value)) counts.set(value, { value, label, count: 0 })
    })
  })
  scoped.forEach((item) => {
    facetValues(item, key).forEach((value) => {
      if (counts.has(value)) counts.get(value)!.count++
    })
  })

  const rank = (v: string) => {
    const i = order?.indexOf(v) ?? -1
    return i === -1 ? Number.MAX_SAFE_INTEGER : i
  }
  return Array.from(counts.values()).filter((option) => key !== "feeling" || option.count > 0).sort((a, b) =>
    order
      ? rank(a.value) - rank(b.value) || a.label.localeCompare(b.label)
      : a.label.localeCompare(b.label)
  )
}

export const sortItems = (items: CatalogItem[], sort: SortKey) => {
  const sorted = [...items]
  switch (sort) {
    case "thc_desc":
      sorted.sort((a, b) => (b.thc ?? -1) - (a.thc ?? -1))
      break
    case "price_asc":
      sorted.sort(
        (a, b) =>
          (a.minPrice ?? Number.MAX_SAFE_INTEGER) -
          (b.minPrice ?? Number.MAX_SAFE_INTEGER)
      )
      break
    case "price_desc":
      sorted.sort((a, b) => (b.minPrice ?? -1) - (a.minPrice ?? -1))
      break
    case "name":
      sorted.sort((a, b) => a.title.localeCompare(b.title))
      break
    default:
      // newest: listCatalog already returns newest first; keep stable order
      break
  }
  // Sold-out items sink to the bottom for every sort.
  return sorted.sort((a, b) => Number(a.soldOut) - Number(b.soldOut))
}

/** True once at least this share of products carries real lab potency. */
export const hasPotencyData = (items: CatalogItem[]) =>
  items.filter((i) => i.thc !== null).length >= 5

/** Enter feeling state in a fresh document even before the tracking engine starts. */
export function replaceCatalogFilterUrl(win: Window, href: string): void {
  const current = new URL(win.location.href)
  const next = new URL(href, current)
  if (!current.searchParams.has("feeling") && next.searchParams.has("feeling")) {
    win.location.replace(next.href)
    return
  }
  win.history.replaceState(shopHistoryState(win), "", href)
}
