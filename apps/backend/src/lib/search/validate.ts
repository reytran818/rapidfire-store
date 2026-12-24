// Validation of filter candidates (from the rule parser or the model) against
// the live catalog vocabulary. Anything unknown is dropped and reported; the
// result can only contain values the catalog really has.

import { catalogFeelings } from "./feelings"
import { contentTokens, foldField } from "./normalize"
import { emptyFilters, type Filters, type RawFilters, SORTS, type Sort, type Vocabulary } from "./types"

export type ValidationResult = {
  filters: Filters
  /** "brands:acme", "sizes:99g" ... values that were not in the vocabulary. */
  dropped: string[]
}

const MAX_TEXT_TOKENS = 6
const MAX_PRICE = 100_000

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter((v): v is string => typeof v === "string").map((v) => v.trim().toLowerCase())
}

function keepKnown(key: string, values: unknown, allowed: Set<string>, dropped: string[]): string[] {
  const out: string[] = []
  for (const v of strings(values)) {
    if (allowed.has(v)) {
      if (!out.includes(v)) out.push(v)
    } else if (v) {
      dropped.push(`${key}:${v}`)
    }
  }
  return out
}

function money(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > MAX_PRICE) {
    return null
  }
  return Math.round(value * 100) / 100
}

/** Free text is data: fold it to plain words so it can only ever be searched. */
export function sanitizeText(value: unknown): string {
  if (typeof value !== "string") {
    return ""
  }
  return contentTokens(foldField(value).slice(0, 120), MAX_TEXT_TOKENS).join(" ")
}

export function validateFilters(raw: RawFilters, vocab: Vocabulary): ValidationResult {
  const dropped: string[] = []
  const filters = emptyFilters()

  filters.categories = keepKnown("categories", raw.categories, new Set(vocab.categories.map((c) => c.handle)), dropped)
  filters.subcategories = keepKnown(
    "subcategories",
    raw.subcategories,
    new Set(vocab.subcategories.map((c) => c.value)),
    dropped
  )
  filters.strain_types = keepKnown(
    "strain_types",
    raw.strain_types,
    new Set(vocab.strain_types.map((c) => c.value)),
    dropped
  )
  filters.brands = keepKnown("brands", raw.brands, new Set(vocab.brands.map((c) => c.slug)), dropped)
  filters.tiers = keepKnown("tiers", raw.tiers, new Set(vocab.tiers.map((c) => c.value)), dropped)
  filters.product_types = keepKnown(
    "product_types",
    raw.product_types,
    new Set(vocab.product_types.map((c) => c.value)),
    dropped
  )
  filters.feelings = keepKnown("feelings", raw.feelings, new Set(catalogFeelings(vocab.feelings?.map((f) => f.value))), dropped)
  filters.sizes = keepKnown("sizes", raw.sizes, new Set(vocab.sizes.map((c) => c.key)), dropped)

  let min = money(raw.price_min)
  let max = money(raw.price_max)
  if (raw.price_min != null && min === null) dropped.push("price_min")
  if (raw.price_max != null && max === null) dropped.push("price_max")
  if (min !== null && max !== null && min > max) {
    ;[min, max] = [max, min]
  }
  filters.price_min = min !== null && min > 0 ? min : null
  filters.price_max = max
  filters.in_stock = raw.in_stock === true

  if (typeof raw.sort === "string" && (SORTS as readonly string[]).includes(raw.sort)) {
    filters.sort = raw.sort as Sort
  } else if (raw.sort != null) {
    dropped.push(`sort:${String(raw.sort)}`)
  }
  filters.text = sanitizeText(raw.text)
  return { filters, dropped }
}

function union(a: string[], b: string[]): string[] {
  return Array.from(new Set([...a, ...b]))
}

/** Combine rule-based and model filters. Explicit numbers from the rules win. */
export function mergeFilters(rules: Filters, ai: Filters): Filters {
  return {
    categories: rules.categories.length ? rules.categories : ai.categories,
    subcategories: rules.subcategories.length ? rules.subcategories : ai.subcategories,
    strain_types: union(rules.strain_types, ai.strain_types),
    brands: union(rules.brands, ai.brands),
    tiers: union(rules.tiers, ai.tiers),
    product_types: union(rules.product_types, ai.product_types),
    sizes: union(rules.sizes, ai.sizes),
    feelings: union(rules.feelings ?? [], ai.feelings ?? []),
    price_min: rules.price_min ?? ai.price_min,
    price_max: rules.price_max ?? ai.price_max,
    in_stock: rules.in_stock || ai.in_stock,
    sort: rules.sort !== "relevance" ? rules.sort : ai.sort,
    similar_to: rules.similar_to ?? ai.similar_to,
    text: ai.text || rules.text,
  }
}
