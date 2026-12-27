// Shared types for smart search. Pure data shapes, no runtime code.

export const SORTS = [
  "relevance",
  "popular",
  "price_asc",
  "price_desc",
  "newest",
  "potency",
] as const
export type Sort = (typeof SORTS)[number]

export const STRAIN_TYPES = ["indica", "sativa", "hybrid", "cbd"] as const
export type StrainType = (typeof STRAIN_TYPES)[number]

export const MODES = ["instant", "smart", "auto"] as const
export type SearchMode = (typeof MODES)[number]

/** What a filter object looks like once it is validated against the vocabulary. */
export type Filters = {
  /** Category handles: flower, vapes, edibles ... */
  categories: string[]
  /** strain_profile.subcategory values: gummy, disposable, cartridge ... */
  subcategories: string[]
  strain_types: string[]
  /** Brand slugs (strain_profile.brands). */
  brands: string[]
  /** Tier values: aaa, fresh-frozen, rare-jars ... */
  tiers: string[]
  /** metadata.product_type, slugified: baby-jeeter, nerds-rope ... */
  product_types: string[]
  /** Canonical size keys in grams: 1g, 3.5g, 7g, 14g, 28g ... */
  sizes: string[]
  /** Reviewed feelings saved on published products. */
  feelings: string[]
  /** USD, major units. */
  price_min: number | null
  price_max: number | null
  in_stock: boolean
  sort: Sort
  /** "More like this" anchor, resolved from a product name. */
  similar_to: { id: string; handle: string; title: string } | null
  /** Free-text remainder (product names, flavours, pack sizes like 10mg). */
  text: string
}

export function emptyFilters(): Filters {
  return {
    categories: [],
    subcategories: [],
    strain_types: [],
    brands: [],
    tiers: [],
    product_types: [],
    sizes: [],
    feelings: [],
    price_min: null,
    price_max: null,
    in_stock: false,
    sort: "relevance",
    similar_to: null,
    text: "",
  }
}

/** Unvalidated filter candidates (from the rule parser or the model). */
export type RawFilters = {
  categories?: unknown
  subcategories?: unknown
  strain_types?: unknown
  brands?: unknown
  tiers?: unknown
  product_types?: unknown
  sizes?: unknown
  feelings?: unknown
  price_min?: unknown
  price_max?: unknown
  in_stock?: unknown
  sort?: unknown
  text?: unknown
}

export type Hit = {
  id: string
  handle: string
  title: string
  thumbnail: string | null
  brand: string | null
  strain_type: string | null
  /** Lowest variant price in USD (major units), null when unpriced. */
  price_from: number | null
  /** Highest price among the same matching sizes. */
  price_to: number | null
  in_stock: boolean
}

export type CatalogCount<T> = T & { count: number }

/** The live catalog's value sets: the only values a filter may contain. */
export type Vocabulary = {
  /** Hash of the value sets (not the counts): changes only when a value appears or goes. */
  version: string
  loaded_at: number
  categories: CatalogCount<{ handle: string; name: string }>[]
  subcategories: CatalogCount<{ value: string; label: string }>[]
  strain_types: CatalogCount<{ value: string }>[]
  brands: CatalogCount<{ slug: string; name: string }>[]
  tiers: CatalogCount<{ value: string; label: string }>[]
  product_types: CatalogCount<{ value: string; label: string }>[]
  sizes: CatalogCount<{ key: string; label: string }>[]
  feelings: CatalogCount<{ value: string }>[]
  price: { min: number | null; max: number | null }
  /** Products with real (non-placeholder) THC data vs all products. */
  potency: { with_data: number; total: number }
  /** Lowercase words seen in titles, brands, categories and line names. */
  words: Set<string>
}

export type SuggestEntry = {
  /** Whether the indexed product has real, certified THC data. Internal snapshot only. */
  has_thc?: boolean
  in_stock_sales_channel_ids?: string[]
  id: string
  handle: string
  title: string
  title_norm: string
  thumbnail: string | null
  brand: string | null
  in_stock: boolean
  sales_channel_ids: string[]
  brand_slugs?: string[]
  category_handles?: string[]
  /** Facts the exact-name rescue (filtersHideNamedProduct) needs to judge every filter the rules can read. */
  subcategory?: string | null
  strain_type?: string | null
  tier?: string | null
  product_type_slug?: string | null
  size_keys?: string[]
  feelings?: string[]
  thc?: number | null
}

export type Snapshot = {
  vocab: Vocabulary
  suggest: SuggestEntry[]
  built_at: number
}
