import { nameSimilarity, nameTokens } from "../coa/similarity"
import type { ListingFactsRead } from "./normalise"
import type { ProductFormat } from "./schema"

// Maps what was read from the packaging onto the store's own catalog
// conventions (see src/lib/convex-catalog-sync.ts and the storefront's
// src/lib/util/size-label.ts):
// - categories: Flower, Pre-Rolls, Vapes, Extracts, Edibles, Accessories;
//   subcategory and tier slugs from category metadata and existing profiles;
// - brands: strain_profile.brands slugs, display names from category metadata;
// - sizes: one "Size" option. Flower is sold by the ounce fraction
//   (denomination 0.125 = 3.5 g ... 1 = 28 g, variant title "0.125oz",
//   one inventory item per size); loose extracts by the gram ("1g"); packaged
//   goods by the unit ("1 unit", "3 units", "5 units") from one shared pool,
//   with the package's own net weight in product metadata (grams or fluid
//   ounces only; milligrams on a label are potency, never a weight).
// Pure: no I/O, unit tested.

// Same rule as toMedusaHandle in src/lib/convex-catalog-sync.ts (kept here so
// this pure module does not load the import pipeline): URL-safe kebab case.
export function toMedusaHandle(text: string | null | undefined): string | undefined {
  if (!text) {
    return undefined
  }
  const handle = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
  return handle || undefined
}

export type VocabCategory = {
  id: string
  handle: string
  name: string
  subcategories: Array<{ slug: string; name: string }>
  tiers: Array<{ slug: string; name: string }>
}

export type CatalogVocab = {
  categories: VocabCategory[]
  brands: Array<{ slug: string; name: string }>
}

export type Suggestion<T> = {
  value: T
  confidence: number
  reason: string
}

type FormatRule = { category: string | null; subcategory: string | null; certainty: number; label: string }

const FORMAT_RULES: Record<ProductFormat, FormatRule> = {
  flower: { category: "flower", subcategory: null, certainty: 0.95, label: "flower" },
  pre_roll: { category: "pre-rolls", subcategory: null, certainty: 0.95, label: "pre-roll" },
  infused_pre_roll: { category: "pre-rolls", subcategory: null, certainty: 0.95, label: "infused pre-roll" },
  vape_cartridge: { category: "vapes", subcategory: "cartridge", certainty: 0.95, label: "vape cartridge" },
  vape_pod: { category: "vapes", subcategory: "pod", certainty: 0.95, label: "vape pod" },
  disposable_vape: { category: "vapes", subcategory: "disposable", certainty: 0.95, label: "disposable vape" },
  vape_battery: { category: "accessories", subcategory: "battery", certainty: 0.9, label: "battery" },
  concentrate: { category: "extracts", subcategory: null, certainty: 0.9, label: "concentrate" },
  edible_gummy: { category: "edibles", subcategory: "gummy", certainty: 0.95, label: "gummies" },
  edible_chocolate: { category: "edibles", subcategory: "chocolate", certainty: 0.95, label: "chocolate" },
  edible_other: { category: "edibles", subcategory: null, certainty: 0.85, label: "edible" },
  beverage: { category: "edibles", subcategory: "beverage", certainty: 0.9, label: "beverage" },
  tincture: { category: "edibles", subcategory: null, certainty: 0.5, label: "tincture" },
  capsule: { category: "edibles", subcategory: null, certainty: 0.5, label: "capsules" },
  topical: { category: null, subcategory: null, certainty: 0, label: "topical" },
  accessory: { category: "accessories", subcategory: null, certainty: 0.8, label: "accessory" },
  other: { category: null, subcategory: null, certainty: 0, label: "product" },
  unknown: { category: null, subcategory: null, certainty: 0, label: "product" },
}

export function formatLabel(format: ProductFormat): string {
  return FORMAT_RULES[format]?.label ?? "product"
}

const round2 = (n: number) => Math.round(n * 100) / 100

function phraseIn(haystack: string, phrase: string): boolean {
  const h = ` ${nameTokens(haystack).join(" ")} `
  const p = nameTokens(phrase).join(" ")
  return p.length > 0 && h.includes(` ${p} `)
}

export function suggestCategory(
  read: ListingFactsRead,
  vocab: CatalogVocab
): Suggestion<{ id: string; handle: string; name: string }> | null {
  const rule = FORMAT_RULES[read.format]
  if (!rule?.category) {
    return null
  }
  const category = vocab.categories.find((c) => c.handle === rule.category)
  if (!category) {
    return null
  }
  return {
    value: { id: category.id, handle: category.handle, name: category.name },
    confidence: round2(read.format_confidence * rule.certainty),
    reason: `The packaging reads as a ${rule.label}${read.product_type ? ` ("${read.product_type.value}")` : ""}.`,
  }
}

/** Subcategory (format) slug valid for the category, from the printed words. */
export function suggestSubcategory(
  read: ListingFactsRead,
  category: VocabCategory | null
): Suggestion<string> | null {
  if (!category) {
    return null
  }
  const known = new Set(category.subcategories.map((s) => s.slug))
  const rule = FORMAT_RULES[read.format]
  if (category.handle === "pre-rolls" && read.unit_count) {
    const slug = read.unit_count.value > 1 ? "multi-pack" : "single-pack"
    if (known.has(slug)) {
      return { value: slug, confidence: round2(read.unit_count.confidence * 0.95), reason: `Pack of ${read.unit_count.value} printed.` }
    }
  }
  if (rule?.subcategory && known.has(rule.subcategory)) {
    return { value: rule.subcategory, confidence: round2(read.format_confidence * 0.95), reason: `Format: ${rule.label}.` }
  }
  // Extracts and the rest: the longest subcategory name printed on the package.
  const printed = [read.product_type?.value, read.product_name?.value].filter(Boolean).join(" ")
  const match = [...category.subcategories]
    .sort((a, b) => b.name.length - a.name.length)
    .find((s) => phraseIn(printed, s.name) || phraseIn(printed, s.slug.replace(/-/g, " ")))
  if (match) {
    const conf = Math.max(read.product_type?.confidence ?? 0, read.product_name?.confidence ?? 0)
    return { value: match.slug, confidence: round2(conf * 0.9), reason: `"${match.name}" is printed on the package.` }
  }
  return null
}

/** Tier label only when its exact name is printed (e.g. "Cured Resin", "Fresh Frozen"). */
export function suggestTier(read: ListingFactsRead, category: VocabCategory | null): Suggestion<string> | null {
  if (!category) {
    return null
  }
  const printed = [read.product_type?.value, read.product_name?.value].filter(Boolean).join(" ")
  if (read.format === "infused_pre_roll" && category.tiers.some((t) => t.slug === "infused")) {
    return { value: "infused", confidence: round2(read.format_confidence * 0.9), reason: "Infused pre-rolls." }
  }
  const tier = [...category.tiers]
    .sort((a, b) => b.name.length - a.name.length)
    .find((t) => t.name.length > 2 && phraseIn(printed, t.name))
  if (!tier) {
    return null
  }
  const conf = Math.max(read.product_type?.confidence ?? 0, read.product_name?.confidence ?? 0)
  return { value: tier.slug, confidence: round2(conf * 0.9), reason: `"${tier.name}" is printed on the package.` }
}

export type BrandMatch = {
  slug: string
  name: string
  is_new: boolean
  score: number
  as_printed: string
  confidence: number
}

export function brandSlug(name: string): string {
  return toMedusaHandle(name.replace(/&/g, " and ")) ?? ""
}

/** Matches the printed brand to an existing store brand where possible. */
export function matchBrand(read: ListingFactsRead, vocab: CatalogVocab): BrandMatch | null {
  const printed = read.brand?.value
  if (!printed) {
    return null
  }
  let best: { slug: string; name: string; score: number } | null = null
  for (const brand of vocab.brands) {
    const score = Math.max(nameSimilarity(printed, brand.name), nameSimilarity(printed, brand.slug.replace(/-/g, " ")))
    if (!best || score > best.score) {
      best = { ...brand, score }
    }
  }
  if (best && best.score >= 0.85) {
    return {
      slug: best.slug,
      name: best.name,
      is_new: false,
      score: best.score,
      as_printed: printed,
      confidence: round2((read.brand?.confidence ?? 0) * best.score),
    }
  }
  const slug = brandSlug(printed)
  if (!slug) {
    return null
  }
  return {
    slug,
    name: titleCase(printed),
    is_new: true,
    score: best?.score ?? 0,
    as_printed: printed,
    confidence: round2((read.brand?.confidence ?? 0) * 0.8),
  }
}

// ---------------------------------------------------------------------------
// Sizes
// ---------------------------------------------------------------------------

export type SizeUnit = "oz" | "g" | "unit"
export type InventoryMode = "shared" | "by_denomination"

export type SizeOption = {
  denomination: number
  // Variant title and "Size" option value, as the catalog sync writes them.
  title: string
  // Customer-facing label, as the storefront formats it ("3.5 g", "1 oz").
  label: string
  // Printed on the packaging (true) or a usual store size offered (false).
  seen: boolean
  selected: boolean
}

export type SizePlan = {
  unit: SizeUnit
  inventory_mode: InventoryMode
  net_weight: number | null
  net_weight_unit: "g" | "fl oz" | null
  pack_size: number | null
  options: SizeOption[]
  notes: string[]
}

const COUNT_UNITS = new Set(["unit", "units"])

// The catalog sync's variant title ("0.125oz", "1g", "1 unit", "3 units").
export function variantTitle(denomination: number, unit: SizeUnit): string {
  if (COUNT_UNITS.has(unit)) {
    return denomination === 1 ? "1 unit" : `${denomination} units`
  }
  return `${denomination}${unit}`
}

const OZ_GRAMS: Record<string, string> = { "0.125": "3.5", "0.25": "7", "0.5": "14", "1": "28" }
const OZ_FRACTION: Record<string, string> = { "0.125": "⅛", "0.25": "¼", "0.5": "½" }

// Mirrors formatSize in apps/storefront/src/lib/util/size-label.ts.
export function sizeLabel(denomination: number, unit: SizeUnit): string {
  const key = String(denomination)
  if (unit === "oz" && denomination < 1 && OZ_GRAMS[key]) return `${OZ_GRAMS[key]} g`
  if (unit === "oz" && denomination === 1) return "1 oz"
  if (unit === "oz") return `${OZ_FRACTION[key] ?? key} oz`
  if (unit === "unit") return `${key} ${denomination > 1 ? "units" : "unit"}`
  return `${key} ${unit}`
}

// Standard California retail flower weights in grams -> ounce fraction.
const GRAMS_TO_OZ: Array<[number, number]> = [
  [3.5, 0.125],
  [7, 0.25],
  [14, 0.5],
  [28, 1],
]

function gramsFromLabel(read: ListingFactsRead): number | null {
  const nw = read.net_weight
  if (!nw) return null
  const unit = nw.unit.toLowerCase().replace(/\./g, "").trim()
  if (unit === "g" || unit === "gram" || unit === "grams" || unit === "gr") return nw.value
  if (unit === "oz" || unit === "ounce" || unit === "ounces") {
    const grams = GRAMS_TO_OZ.find(([, oz]) => Math.abs(oz - nw.value) < 1e-9)?.[0]
    return grams ?? null
  }
  return null
}

function option(denomination: number, unit: SizeUnit, seen: boolean, selected: boolean): SizeOption {
  return { denomination, title: variantTitle(denomination, unit), label: sizeLabel(denomination, unit), seen, selected }
}

const PACKAGED_FORMATS = new Set<ProductFormat>([
  "pre_roll",
  "infused_pre_roll",
  "vape_cartridge",
  "vape_pod",
  "disposable_vape",
  "vape_battery",
  "edible_gummy",
  "edible_chocolate",
  "edible_other",
  "beverage",
  "tincture",
  "capsule",
  "topical",
  "accessory",
])

/** Sizes and inventory model for a new product, from what the package shows. */
export function proposeSizes(read: ListingFactsRead, categoryHandle: string | null): SizePlan {
  const notes: string[] = []
  const nw = read.net_weight
  const nwUnit = nw?.unit.toLowerCase().replace(/\./g, "").trim() ?? ""
  if (nw && /^(mg|milligrams?)$/.test(nwUnit)) {
    notes.push("The milligram amount on the label is a cannabinoid amount, not a weight; it is not used as a size.")
  }
  const grams = gramsFromLabel(read)
  const isVolume = nw && /^(fl ?oz|fluid ounces?)$/.test(nwUnit)
  if (nw && /^(ml|milliliters?|millilitres?)$/.test(nwUnit)) {
    notes.push(`Volume printed in mL (${nw.as_printed} ${nw.unit}); the store lists volumes in fluid ounces, so enter it by hand.`)
  }

  const isFlower = categoryHandle === "flower" || read.format === "flower"
  const isLooseExtract = (categoryHandle === "extracts" || read.format === "concentrate") && !PACKAGED_FORMATS.has(read.format)

  if (isFlower) {
    const oz = grams !== null ? GRAMS_TO_OZ.find(([g]) => Math.abs(g - grams) < 1e-9)?.[1] ?? null : null
    if (grams !== null && oz === null) {
      notes.push(`${grams} g is not a standard flower size (3.5 g, 7 g, 14 g, 28 g); sold by the gram instead.`)
      return {
        unit: "g",
        inventory_mode: "by_denomination",
        net_weight: grams,
        net_weight_unit: "g",
        pack_size: null,
        options: [option(grams, "g", true, true)],
        notes,
      }
    }
    const standard = [0.125, 0.25, 0.5, 1]
    if (oz === null) {
      notes.push("No net weight was readable; pick the sizes this flower is sold in.")
    }
    return {
      unit: "oz",
      inventory_mode: "by_denomination",
      net_weight: grams,
      net_weight_unit: grams !== null ? "g" : null,
      pack_size: null,
      options: standard.map((d) => option(d, "oz", d === oz, d === oz)),
      notes,
    }
  }

  if (isLooseExtract) {
    const standard = [1, 3, 7]
    const seen = grams
    const list = [...new Set([...(seen !== null ? [seen] : []), ...standard])].sort((a, b) => a - b)
    if (seen === null) {
      notes.push("No net weight was readable; pick the sizes this extract is sold in.")
    }
    return {
      unit: "g",
      inventory_mode: "by_denomination",
      net_weight: seen,
      net_weight_unit: seen !== null ? "g" : null,
      pack_size: null,
      options: list.map((d) => option(d, "g", d === seen, d === seen)),
      notes,
    }
  }

  // Packaged goods: sold per unit from one shared stock pool.
  const pack = read.unit_count && read.unit_count.value > 1 ? read.unit_count.value : null
  if (read.format === "unknown" || read.format === "other") {
    notes.push("The format is unclear; check the category and sizes.")
  }
  return {
    unit: "unit",
    inventory_mode: "shared",
    net_weight: grams ?? (isVolume ? nw!.value : null),
    net_weight_unit: grams !== null ? "g" : isVolume ? "fl oz" : null,
    pack_size: pack,
    options: [1, 3, 5].map((d) => option(d, "unit", d === 1, d === 1)),
    notes,
  }
}

/** Size words for the copy writer ("3.5 g", "5-pack, 2.5 g", "8 fl oz"). */
export function packageSizeText(plan: Pick<SizePlan, "net_weight" | "net_weight_unit" | "pack_size">): string | null {
  const weight = plan.net_weight !== null && plan.net_weight_unit ? `${plan.net_weight} ${plan.net_weight_unit}` : null
  const pack = plan.pack_size ? `${plan.pack_size}-pack` : null
  return [pack, weight].filter(Boolean).join(", ") || null
}

// ---------------------------------------------------------------------------
// Title and handle
// ---------------------------------------------------------------------------

const KEEP_UPPER = /\d|^[A-Z]{1,2}$|^#/

/** "BLUE DREAM OG" -> "Blue Dream OG"; mixed case is kept as printed. */
export function titleCase(text: string): string {
  const trimmed = text.replace(/\s+/g, " ").trim()
  if (trimmed !== trimmed.toUpperCase() || !/[A-Z]/.test(trimmed)) {
    return trimmed
  }
  return trimmed
    .split(" ")
    .map((word) => (KEEP_UPPER.test(word) ? word : word.charAt(0) + word.slice(1).toLowerCase()))
    .join(" ")
}

function withoutWords(text: string, remove: Array<string | null | undefined>): string {
  let out = ` ${text} `
  for (const phrase of remove) {
    if (!phrase) continue
    const escaped = phrase.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    if (escaped) {
      out = out.replace(new RegExp(`\\s${escaped}(?=\\s)`, "ig"), " ")
    }
  }
  return out.replace(/\s+/g, " ").trim()
}

/**
 * Catalog titles are the strain or flavour name ("Gelato", "Smackin Apple");
 * the brand lives in the strain profile. Falls back to the printed product
 * name without the brand, then brand + format.
 */
export function proposeTitle(read: ListingFactsRead, brand: BrandMatch | null): string {
  if (read.strain_name?.value) {
    return titleCase(read.strain_name.value)
  }
  if (read.product_name?.value) {
    const name = withoutWords(read.product_name.value, [read.brand?.value, brand?.name])
    if (name) {
      return titleCase(name)
    }
  }
  const brandName = brand?.name ?? (read.brand?.value ? titleCase(read.brand.value) : "")
  const label = formatLabel(read.format)
  return [brandName, label === "product" ? "" : label.charAt(0).toUpperCase() + label.slice(1)]
    .filter(Boolean)
    .join(" ") || "New product"
}

/** "stiiizy-1g-pod-gelato" (brand, size, format, name), like the catalog's handles. */
export function proposeHandle(input: {
  title: string
  brand_slug: string | null
  size_text: string | null
  subcategory: string | null
}): string {
  const size = input.size_text ? input.size_text.replace(/\s+/g, "").replace(/\./g, "") : null
  const parts = [input.brand_slug, size, input.subcategory, input.title]
  const handle = toMedusaHandle(parts.filter(Boolean).join("-")) ?? "new-product"
  // Drop a word repeated right after itself ("stiiizy-stiiizy-...").
  const words = handle.split("-").filter((w, i, all) => w !== all[i - 1])
  return words.join("-").slice(0, 120).replace(/-+$/, "")
}

export function uniqueHandle(handle: string, taken: Set<string>): string {
  if (!taken.has(handle)) {
    return handle
  }
  for (let i = 2; i < 1000; i++) {
    const candidate = `${handle}-${i}`
    if (!taken.has(candidate)) {
      return candidate
    }
  }
  return `${handle}-${Date.now()}`
}
