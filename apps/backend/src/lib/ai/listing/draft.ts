import {
  formatLabel,
  matchBrand,
  packageSizeText,
  proposeHandle,
  proposeSizes,
  proposeTitle,
  suggestCategory,
  suggestSubcategory,
  suggestTier,
  uniqueHandle,
  type BrandMatch,
  type CatalogVocab,
  type SizePlan,
  type Suggestion,
} from "./catalog"
import {
  checkCopy,
  checkTitle,
  cleanModelCopy,
  hasBlock,
  photoWarnings,
  type CheckContext,
  type CleanedCopy,
  type PhotoWarning,
  type Violation,
} from "./compliance"
import type { ListingFactsRead, PotencyRead } from "./normalise"
import type { ListingCopy } from "./schema"

// Builds what staff review, from the label reading, the store's catalog and
// the writer's answer. Pure.

export const DESCRIPTION_SOURCE_PHOTO = "generated-photo-v1"
const CONFIDENT = 0.8

// ---------------------------------------------------------------------------
// Product proposal (new products) / catalog context (existing products)
// ---------------------------------------------------------------------------

export type ProductProposal = {
  title: string
  // Free handle to use, and the natural one (taken when the product exists).
  handle: string
  base_handle: string
  category: Suggestion<{ id: string; handle: string; name: string }> | null
  subcategory: Suggestion<string> | null
  tier: Suggestion<string> | null
  brand: BrandMatch | null
  strain_type: { value: "indica" | "sativa" | "hybrid" | "cbd"; confidence: number; as_printed: string } | null
  sizes: SizePlan
  format_label: string
}

export function proposeProduct(read: ListingFactsRead, vocab: CatalogVocab, takenHandles: Set<string>): ProductProposal {
  const category = suggestCategory(read, vocab)
  const vocabCategory = category ? vocab.categories.find((c) => c.id === category.value.id) ?? null : null
  const subcategory = suggestSubcategory(read, vocabCategory)
  const tier = suggestTier(read, vocabCategory)
  const brand = matchBrand(read, vocab)
  const sizes = proposeSizes(read, category?.value.handle ?? null)
  const title = proposeTitle(read, brand)
  const baseHandle = proposeHandle({
    title,
    brand_slug: brand?.slug ?? null,
    size_text: sizes.net_weight !== null && sizes.net_weight_unit === "g" ? `${sizes.net_weight}g` : null,
    subcategory: subcategory?.value ?? null,
  })
  const handle = uniqueHandle(baseHandle, takenHandles)
  const subName = subcategory && vocabCategory?.subcategories.find((s) => s.slug === subcategory.value)?.name
  return {
    title,
    handle,
    base_handle: baseHandle,
    category,
    subcategory,
    tier,
    brand,
    strain_type: read.strain_type
      ? { value: read.strain_type.value, confidence: read.strain_type.confidence, as_printed: read.strain_type.as_printed }
      : null,
    sizes,
    format_label: (subName ?? formatLabel(read.format)).toLowerCase(),
  }
}

/** What the store already knows about an existing product (widget mode). */
export type ExistingProduct = {
  id: string
  title: string
  handle: string
  description: string | null
  subtitle: string | null
  metadata: Record<string, unknown> | null
  category: { id: string; handle: string; name: string } | null
  brand: { slug: string; name: string } | null
  strain_type: string | null
  subcategory: string | null
  tier: string | null
  size_labels: string[]
  images: Array<{ id: string; url: string; metadata: Record<string, unknown> | null }>
}

// ---------------------------------------------------------------------------
// Facts for the writer (text only)
// ---------------------------------------------------------------------------

export type WriterFacts = {
  // Null when the title failed its own check (checkTitle): the writer then
  // gets no name to repeat, and the plain fallbacks leave it out.
  title: string | null
  brand: string | null
  category: string | null
  format: string
  tier_label: string | null
  strain_type: string | null
  package_size: string | null
  sizes: string[]
  photos: Array<{ photo: number; view: string; shows: string }>
}

function tierName(vocab: CatalogVocab, categoryId: string | undefined, slug: string | null | undefined): string | null {
  if (!slug) return null
  const category = vocab.categories.find((c) => c.id === categoryId)
  return category?.tiers.find((t) => t.slug === slug)?.name ?? null
}

/**
 * Names the copy check may mask everywhere: only names the catalog ALREADY
 * has (the product's brand when it is a known brand, its category name, its
 * tier label). Never the title, and never a brand read off a label that the
 * store does not know yet.
 */
export function catalogNames(
  facts: Pick<WriterFacts, "brand" | "category" | "tier_label">,
  vocab: CatalogVocab
): string[] {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const out: string[] = []
  if (facts.brand && vocab.brands.some((b) => same(b.name, facts.brand as string))) out.push(facts.brand)
  if (facts.category && vocab.categories.some((c) => same(c.name, facts.category as string))) out.push(facts.category)
  if (facts.tier_label && vocab.categories.some((c) => c.tiers.some((t) => same(t.name, facts.tier_label as string)))) {
    out.push(facts.tier_label)
  }
  return out
}

/** The title's own check (checkTitle), with the catalog names masked. */
export function titleViolations(
  title: string | null | undefined,
  names: string[],
  strainType: string | null | undefined
): Violation[] {
  return title ? checkTitle(title, { names, cbd_type: strainType === "cbd" }) : []
}

/**
 * Only catalog-style facts go to the writer: never potency, batch, dates,
 * flavour or anything else read from the label that the copy must not say.
 * A title that fails its own check is withheld (null).
 */
export function buildWriterFacts(input: {
  read: ListingFactsRead
  proposal: ProductProposal
  vocab: CatalogVocab
  existing?: ExistingProduct | null
}): WriterFacts {
  const { read, proposal, vocab, existing } = input
  const selected = proposal.sizes.options.filter((o) => o.selected).map((o) => o.label)
  const tier = existing?.tier ?? (proposal.tier && proposal.tier.confidence >= CONFIDENT ? proposal.tier.value : null)
  const categoryId = existing?.category?.id ?? proposal.category?.value.id
  const brand = existing?.brand?.name ?? proposal.brand?.name ?? null
  const category = existing?.category?.name ?? proposal.category?.value.name ?? null
  const tierLabel = tierName(vocab, categoryId, tier)
  const strainType =
    existing?.strain_type ??
    (proposal.strain_type && proposal.strain_type.confidence >= CONFIDENT ? proposal.strain_type.value : null)
  const title = existing?.title ?? proposal.title
  const names = catalogNames({ brand, category, tier_label: tierLabel }, vocab)
  return {
    title: hasBlock(titleViolations(title, names, strainType)) ? null : title,
    brand,
    category,
    format: proposal.format_label,
    tier_label: tierLabel,
    strain_type: strainType,
    package_size: packageSizeText(proposal.sizes),
    sizes: existing?.size_labels.length ? existing.size_labels : selected,
    photos: read.photos.map((p) => ({ photo: p.image, view: p.view.replace(/_/g, " "), shows: p.visible_description })),
  }
}

function capitalise(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text
}

function listWords(items: string[], last = "and"): string {
  if (items.length <= 1) return items[0] ?? ""
  return `${items.slice(0, -1).join(", ")} ${last} ${items[items.length - 1]}`
}

/** A plain description that only restates the facts (used when the model copy is unusable). */
export function fallbackDescription(facts: WriterFacts): string {
  const article = /^[aeiou]/i.test(facts.format) ? "an" : "a"
  const parts = [
    facts.title
      ? `${facts.title} is ${article} ${facts.format}${facts.brand ? ` from ${facts.brand}` : ""}.`
      : `This ${facts.format}${facts.brand ? ` is from ${facts.brand}` : " is listed in the catalog"}.`,
  ]
  if (facts.strain_type) {
    parts.push(`It is listed as ${facts.strain_type === "indica" ? "an indica" : `a ${facts.strain_type}`}.`)
  }
  if (facts.package_size) {
    parts.push(`Package size: ${facts.package_size}.`)
  } else if (facts.sizes.length) {
    parts.push(`It comes in ${listWords(facts.sizes, "or")}.`)
  }
  return parts.join(" ")
}

export function fallbackSubtitle(facts: WriterFacts): string {
  const type = facts.strain_type && facts.strain_type !== "cbd" ? `${capitalise(facts.strain_type)} ${facts.format}` : capitalise(facts.format)
  const size = facts.package_size ?? (facts.sizes.length ? listWords(facts.sizes, "or") : "")
  return size ? `${type} · ${size}` : type
}

export function fallbackAlt(facts: WriterFacts, photo: number): string {
  const view = facts.photos.find((p) => p.photo === photo)?.view ?? "photo"
  const name = facts.title ?? capitalise(facts.format)
  return `${name}${facts.brand ? ` by ${facts.brand}` : ""}, ${facts.title ? `${facts.format}, ` : ""}${view} of the package`.slice(0, 125)
}

// ---------------------------------------------------------------------------
// The review draft
// ---------------------------------------------------------------------------

export type LabSuggestion = {
  field: "thc_percentage" | "cbd_percentage" | "thc_mg_per_unit" | "thc_mg_total" | "cbd_mg_per_unit" | "cbd_mg_total" | null
  label: string
  value: number | null
  as_printed: string
  unit: string
  basis: string
  image: number | null
  confidence: number
  // Always "package_label" + unverified: never written by this feature.
  source: "package_label"
  verified: false
  note: string
}

export function labSuggestions(potency: PotencyRead[]): LabSuggestion[] {
  return potency.map((p) => {
    const thc = p.analyte === "thc" || p.analyte === "total_thc"
    const cbd = p.analyte === "cbd" || p.analyte === "total_cbd"
    let field: LabSuggestion["field"] = null
    if (thc || cbd) {
      const prefix = thc ? "thc" : "cbd"
      if (p.basis === "percent") field = `${prefix}_percentage` as LabSuggestion["field"]
      if (p.basis === "mg_per_unit") field = `${prefix}_mg_per_unit` as LabSuggestion["field"]
      if (p.basis === "mg_per_package") field = `${prefix}_mg_total` as LabSuggestion["field"]
    }
    return {
      field,
      label: p.label,
      value: p.value,
      as_printed: p.as_printed,
      unit: p.unit,
      basis: p.basis,
      image: p.image,
      confidence: p.confidence,
      source: "package_label" as const,
      verified: false as const,
      note: "As printed on the package. Not a lab result: confirm it from the certificate of analysis (Lab data page) before it can be shown.",
    }
  })
}

export type FactRow = {
  key: string
  label: string
  value: string
  image: number | null
  confidence: number
}

export function factRows(read: ListingFactsRead): FactRow[] {
  const rows: FactRow[] = []
  const add = (key: string, label: string, value: string | null | undefined, image: number | null, confidence: number) => {
    if (value) rows.push({ key, label, value, image, confidence })
  }
  add("brand", "Brand", read.brand?.value, read.brand?.image ?? null, read.brand?.confidence ?? 0)
  add("product_name", "Product name", read.product_name?.value, read.product_name?.image ?? null, read.product_name?.confidence ?? 0)
  add("strain_name", "Strain / name", read.strain_name?.value, read.strain_name?.image ?? null, read.strain_name?.confidence ?? 0)
  add("product_type", "Type as printed", read.product_type?.value, read.product_type?.image ?? null, read.product_type?.confidence ?? 0)
  add("format", "Format", read.format === "unknown" ? null : formatLabel(read.format), null, read.format_confidence)
  add(
    "net_weight",
    "Net weight",
    read.net_weight ? read.net_weight.text || `${read.net_weight.as_printed} ${read.net_weight.unit}` : null,
    read.net_weight?.image ?? null,
    read.net_weight?.confidence ?? 0
  )
  add("unit_count", "Units in package", read.unit_count ? read.unit_count.text || read.unit_count.as_printed : null, read.unit_count?.image ?? null, read.unit_count?.confidence ?? 0)
  add("strain_type", "Strain type", read.strain_type?.as_printed, read.strain_type?.image ?? null, read.strain_type?.confidence ?? 0)
  add("batch", "Batch / lot", read.batch_or_lot?.value, read.batch_or_lot?.image ?? null, read.batch_or_lot?.confidence ?? 0)
  add("packaged_on", "Packaged on", read.packaged_on?.as_printed, read.packaged_on?.image ?? null, read.packaged_on?.confidence ?? 0)
  add("test_date", "Test date (as printed)", read.test_date?.as_printed, read.test_date?.image ?? null, read.test_date?.confidence ?? 0)
  add("flavour", "Flavour (as printed)", read.flavour?.value, read.flavour?.image ?? null, read.flavour?.confidence ?? 0)
  const mark = (status: string) => (status === "visible" ? "Visible" : status === "not_visible" ? "Not visible" : "Unclear")
  rows.push({ key: "universal_symbol", label: "Universal symbol", value: mark(read.universal_symbol.status), image: read.universal_symbol.image, confidence: 1 })
  rows.push({ key: "government_warning", label: "Government warning", value: mark(read.government_warning.status), image: read.government_warning.image, confidence: 1 })
  return rows
}

export type AttributeSuggestion = {
  field: "brand" | "strain_type" | "subcategory" | "tier" | "net_weight" | "pack_size"
  label: string
  current: string | number | null
  proposed: string | number
  // For net weight: the unit that goes with it.
  unit?: string | null
  display: string
  confidence: number
  selected: boolean
  note: string | null
}

export function attributeSuggestions(proposal: ProductProposal, existing: ExistingProduct | null): AttributeSuggestion[] {
  const out: AttributeSuggestion[] = []
  const meta = existing?.metadata ?? {}
  const pick = (current: unknown, confidence: number) =>
    (current === null || current === undefined || current === "") && confidence >= CONFIDENT
  if (proposal.brand) {
    const current = existing ? existing.brand?.slug ?? null : null
    out.push({
      field: "brand",
      label: "Brand",
      current,
      proposed: proposal.brand.slug,
      display: proposal.brand.name,
      confidence: proposal.brand.confidence,
      selected: pick(current, proposal.brand.confidence),
      note: proposal.brand.is_new ? `New brand (printed "${proposal.brand.as_printed}"); not in the store yet.` : null,
    })
  }
  if (proposal.strain_type) {
    const current = existing?.strain_type ?? null
    out.push({
      field: "strain_type",
      label: "Strain type",
      current,
      proposed: proposal.strain_type.value,
      display: capitalise(proposal.strain_type.value),
      confidence: proposal.strain_type.confidence,
      selected: pick(current, proposal.strain_type.confidence),
      note: `Printed "${proposal.strain_type.as_printed}". A classification only, never an effect.`,
    })
  }
  if (proposal.subcategory) {
    const current = existing?.subcategory ?? null
    out.push({
      field: "subcategory",
      label: "Format (subcategory)",
      current,
      proposed: proposal.subcategory.value,
      display: proposal.subcategory.value,
      confidence: proposal.subcategory.confidence,
      selected: pick(current, proposal.subcategory.confidence),
      note: proposal.subcategory.reason,
    })
  }
  if (proposal.tier) {
    const current = existing?.tier ?? null
    out.push({
      field: "tier",
      label: "Tier label",
      current,
      proposed: proposal.tier.value,
      display: proposal.tier.value,
      confidence: proposal.tier.confidence,
      selected: pick(current, proposal.tier.confidence),
      note: proposal.tier.reason,
    })
  }
  if (proposal.sizes.net_weight !== null && proposal.sizes.net_weight_unit) {
    const current = typeof meta.net_weight === "number" || typeof meta.net_weight === "string" ? (meta.net_weight as number | string) : null
    out.push({
      field: "net_weight",
      label: "Net weight (per package)",
      current: current === null ? null : `${current} ${meta.net_weight_unit ?? ""}`.trim(),
      proposed: proposal.sizes.net_weight,
      unit: proposal.sizes.net_weight_unit,
      display: `${proposal.sizes.net_weight} ${proposal.sizes.net_weight_unit}`,
      confidence: 0.9,
      selected: current === null,
      note: null,
    })
  }
  if (proposal.sizes.pack_size) {
    const current = typeof meta.pack_size === "number" ? meta.pack_size : null
    out.push({
      field: "pack_size",
      label: "Pack size",
      current,
      proposed: proposal.sizes.pack_size,
      display: `${proposal.sizes.pack_size}-pack`,
      confidence: 0.9,
      selected: current === null,
      note: null,
    })
  }
  return out
}

export type AltText = {
  image: number
  text: string
  violations: Violation[]
  fallback_used: boolean
}

export type ListingDraft = {
  facts: FactRow[]
  writer_facts: WriterFacts
  proposal: ProductProposal
  description: CleanedCopy
  subtitle: CleanedCopy
  alt_texts: AltText[]
  attributes: AttributeSuggestion[]
  lab_suggestions: LabSuggestion[]
  warnings: PhotoWarning[]
  notes: string
  description_source: typeof DESCRIPTION_SOURCE_PHOTO
  // The proposed (or existing) title's own check, for staff to fix before
  // saving; blocks are refused on save.
  title_violations: Violation[]
}

/**
 * The copy check's context. `names` are catalog names that already exist
 * (catalogNames); the title is masked once only when it passes checkTitle
 * with no block; numbers are grounded by the facts without the title.
 */
export function checkContextFor(
  facts: WriterFacts,
  source: CheckContext["source"],
  names: string[],
  title: string | null = facts.title
): CheckContext {
  const titleOk = Boolean(title) && !hasBlock(titleViolations(title, names, facts.strain_type))
  return {
    facts,
    names,
    title: titleOk ? title : null,
    cbd_type: facts.strain_type === "cbd",
    source,
  }
}

export function buildDraft(input: {
  read: ListingFactsRead
  proposal: ProductProposal
  facts: WriterFacts
  copy: ListingCopy | null
  existing?: ExistingProduct | null
  // Names the catalog already has (catalogNames).
  catalog_names: string[]
}): ListingDraft {
  const { read, proposal, facts, copy } = input
  const ctx = checkContextFor(facts, "model", input.catalog_names)
  const description = cleanModelCopy(copy?.description ?? "", "description", ctx, fallbackDescription(facts))
  const subtitle = cleanModelCopy(copy?.subtitle ?? "", "subtitle", ctx, fallbackSubtitle(facts))
  const alt_texts: AltText[] = read.photos.map((photo) => {
    const raw = copy?.alt_texts.find((a) => a.image === photo.image)?.alt_text ?? ""
    const cleaned = cleanModelCopy(raw.slice(0, 200), "alt_text", ctx, fallbackAlt(facts, photo.image))
    const text = cleaned.text.length > 125 ? fallbackAlt(facts, photo.image) : cleaned.text
    return { image: photo.image, text, violations: checkCopy(text, "alt_text", ctx), fallback_used: cleaned.fallback_used }
  })
  return {
    facts: factRows(read),
    writer_facts: facts,
    proposal,
    description,
    subtitle,
    alt_texts,
    attributes: attributeSuggestions(proposal, input.existing ?? null),
    lab_suggestions: labSuggestions(read.potency),
    warnings: photoWarnings(read),
    notes: read.notes,
    description_source: DESCRIPTION_SOURCE_PHOTO,
    title_violations: titleViolations(input.existing?.title ?? proposal.title, input.catalog_names, facts.strain_type),
  }
}
