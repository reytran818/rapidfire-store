import { MedusaError } from "@medusajs/framework/utils"
import { weightSize } from "../../inventory/weight"
import { decideProductUpdate, hashText } from "../../../scripts/apply-product-descriptions"
import { variantTitle, type InventoryMode, type SizeUnit } from "./catalog"
import { DESCRIPTION_SOURCE_PHOTO, type ExistingProduct } from "./draft"

// Pure builders for what the listing assistant writes. Workflows in
// src/workflows/listing run them; nothing here touches the database.
//
// Human-edit protection follows src/scripts/apply-product-descriptions.ts
// (decideProductUpdate, unit tested there): a description is written only
// when the product has none, or when the one it has was generated and has
// not been edited since (its hash still matches). On top of that:
// - text saved exactly as the assistant drafted it is marked
//   description_source = "generated-photo-v1" with the content hashes, so a
//   later run may refresh it while nobody has touched it;
// - text staff changed in the review is marked "edited-generated-photo-v1"
//   (not "generated..."), so it counts as human-written and is never
//   replaced by a later run; an edited subtitle gets the "kept" marker.
// Lab data is NEVER part of these payloads: package-label potency is only a
// suggestion shown to staff (see draft.ts labSuggestions).

export const EDITED_SOURCE = `edited-${DESCRIPTION_SOURCE_PHOTO}`
export const ALT_SOURCE = DESCRIPTION_SOURCE_PHOTO

export type CopyChoice = {
  text: string
  // What the assistant drafted (after the compliance check).
  drafted: string
}

function edited(choice: CopyChoice): boolean {
  return choice.text.trim() !== choice.drafted.trim()
}

/** Metadata for copy the assistant wrote on a product that had none of its own. */
export function copyMetadata(
  base: Record<string, unknown>,
  description: CopyChoice,
  subtitle: CopyChoice | null,
  nowIso: string
): Record<string, unknown> {
  const descriptionEdited = edited(description)
  const meta: Record<string, unknown> = {
    ...base,
    description_source: descriptionEdited ? EDITED_SOURCE : DESCRIPTION_SOURCE_PHOTO,
    description_generated_at: nowIso,
  }
  if (descriptionEdited) {
    delete meta.description_generated_hash
  } else {
    meta.description_generated_hash = hashText(description.text.trim())
  }
  meta.subtitle_generated_hash = subtitle && !edited(subtitle) ? hashText(subtitle.text.trim()) : "kept"
  return meta
}

export type CopyDecision =
  | { action: "write"; description?: string; subtitle?: string; metadata: Record<string, unknown> }
  | { action: "unchanged" }
  | { action: "skip"; reason: "human_description" | "edited_after_generation" }

/**
 * Existing product: may the reviewed copy be written? Uses the description
 * script's rules, then re-stamps the metadata for the photo source.
 */
export function decideCopyUpdate(
  current: Pick<ExistingProduct, "description" | "subtitle" | "metadata">,
  description: CopyChoice,
  subtitle: CopyChoice | null,
  nowIso: string
): CopyDecision {
  const decision = decideProductUpdate(
    { description: current.description, subtitle: current.subtitle, metadata: current.metadata },
    { description: description.text.trim(), subtitle: subtitle?.text.trim() ?? current.subtitle ?? "" },
    nowIso
  )
  if (decision.action !== "update") {
    return decision
  }
  const writeSubtitle = subtitle !== null && decision.update.subtitle !== undefined
  const metadata = copyMetadata(
    current.metadata ?? {},
    description,
    writeSubtitle ? subtitle : null,
    nowIso
  )
  if (!writeSubtitle) {
    // The subtitle stays as it is: keep the script's verdict on who owns it.
    metadata.subtitle_generated_hash = decision.update.metadata.subtitle_generated_hash
  }
  if (decision.update.description === undefined) {
    // Description unchanged; keep its existing source and hash.
    metadata.description_source = current.metadata?.description_source ?? metadata.description_source
    metadata.description_generated_hash = decision.update.metadata.description_generated_hash
  }
  return {
    action: "write",
    ...(decision.update.description !== undefined ? { description: description.text.trim() } : {}),
    ...(writeSubtitle ? { subtitle: subtitle!.text.trim() } : {}),
    metadata,
  }
}

/**
 * Existing product, subtitle only (the description was not ticked). The
 * subtitle is written when the product has none, or when the one it has is
 * still the generated one (its hash matches subtitle_generated_hash), or
 * when staff chose to replace human-written copy. Text saved as drafted
 * keeps a hash (a later run may refresh it); edited text, or text that
 * replaced a human subtitle, is marked "kept" so nothing replaces it later.
 */
export function decideSubtitleOnly(
  current: Pick<ExistingProduct, "subtitle" | "metadata">,
  subtitle: CopyChoice,
  overwriteHuman: boolean
): { action: "write"; subtitle: string; hash: string } | { action: "unchanged" } | { action: "skip" } {
  const text = subtitle.text.trim()
  const existing = (current.subtitle ?? "").trim()
  if (!text || text === existing) {
    return { action: "unchanged" }
  }
  const owned = !existing || current.metadata?.subtitle_generated_hash === hashText(current.subtitle as string)
  if (!owned && !overwriteHuman) {
    return { action: "skip" }
  }
  return { action: "write", subtitle: text, hash: owned && !edited(subtitle) ? hashText(text) : "kept" }
}

export function altMetadata(alt: CopyChoice, base: Record<string, unknown> | null = null): Record<string, unknown> {
  const text = alt.text.trim()
  return {
    ...(base ?? {}),
    alt: text,
    alt_source: edited(alt) ? "staff" : ALT_SOURCE,
    alt_hash: hashText(text),
  }
}

// ---------------------------------------------------------------------------
// New draft product
// ---------------------------------------------------------------------------

export type SizesInput = {
  unit: SizeUnit
  inventory_mode: InventoryMode
  denominations: number[]
  net_weight: number | null
  net_weight_unit: "g" | "fl oz" | null
  pack_size: number | null
}

export type ImageInput = {
  url: string
  alt: CopyChoice | null
}

export type CreateDraftData = {
  title: string
  handle: string
  description: CopyChoice
  subtitle: CopyChoice
  category_id: string | null
  brand_slug: string | null
  strain_type: "indica" | "sativa" | "hybrid" | "cbd" | null
  subcategory: string | null
  tier: string | null
  sizes: SizesInput
  images: ImageInput[]
}

export type StockPlan = {
  items: Array<{ sku: string; title: string; stocked_quantity: 0; stock_unit?: "half_gram" }>
  links: Array<{ variant_sku: string; item_sku: string; required_quantity: number }>
}

/** Pack pools count the smallest pack, so every larger size must consume exact units. */
export function validateSharedPackSizes(sizes: SizesInput): void {
  if (sizes.inventory_mode !== "shared" || sizes.unit !== "unit") return
  const smallest = Math.min(...sizes.denominations)
  if (!sizes.denominations.length || sizes.denominations.some((d) => !Number.isSafeInteger(d) || d <= 0 || d % smallest !== 0)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Shared pack sizes must be whole-number multiples of the smallest size.")
  }
}

/** Same inventory model as the catalog sync, with every level at 0 (not stocked). */
export function buildStockPlan(title: string, handle: string, sizes: SizesInput): StockPlan {
  validateSharedPackSizes(sizes)
  const denominations = [...new Set(sizes.denominations)].sort((a, b) => a - b)
  if (sizes.inventory_mode === "shared") {
    const sku = `${handle}-pool`
    const smallest = denominations.length ? denominations[0] : 1
    const weights = sizes.unit === "unit" ? null : denominations.map((d) => {
      try {
        const weight = weightSize(variantTitle(d, sizes.unit))
        if (weight === null) throw new Error("A weight size must be a whole number of half-grams (0.5 g).")
        return weight
      } catch (error) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, (error as Error).message)
      }
    })
    return {
      items: [{ sku, title: `${title} (shared stock)`, stocked_quantity: 0, ...(weights ? { stock_unit: "half_gram" as const } : {}) }],
      links: denominations.map((d, i) => ({
        variant_sku: `${handle}-${d}`,
        item_sku: sku,
        required_quantity: weights ? weights[i] : d / smallest,
      })),
    }
  }
  return {
    items: denominations.map((d) => ({
      sku: `${handle}-${d}`,
      title: `${title} (${variantTitle(d, sizes.unit)})`,
      stocked_quantity: 0 as const,
    })),
    links: denominations.map((d) => ({ variant_sku: `${handle}-${d}`, item_sku: `${handle}-${d}`, required_quantity: 1 })),
  }
}

export type CreateProductPayload = {
  title: string
  handle: string
  subtitle: string
  description: string
  status: "draft"
  thumbnail?: string
  images: Array<{ url: string; metadata: Record<string, unknown> }>
  category_ids: string[]
  shipping_profile_id: string
  sales_channels: Array<{ id: string }>
  options: Array<{ title: "Size"; values: string[] }>
  variants: Array<{
    title: string
    sku: string
    manage_inventory: false
    allow_backorder: false
    options: { Size: string }
    prices: []
    metadata: { denomination: number }
  }>
  metadata: Record<string, unknown>
}

export function buildCreateProduct(
  data: CreateDraftData,
  ctx: { sales_channel_id: string; shipping_profile_id: string; now_iso: string }
): { product: CreateProductPayload; strain: Record<string, unknown>; stock: StockPlan } {
  const denominations = [...new Set(data.sizes.denominations)].sort((a, b) => a - b)
  const titles = denominations.map((d) => variantTitle(d, data.sizes.unit))
  const images = data.images.map((img) => ({
    url: img.url,
    metadata: img.alt && img.alt.text.trim() ? altMetadata(img.alt) : {},
  }))
  const metadata = copyMetadata(
    {
      inventory_mode: data.sizes.inventory_mode,
      unit: data.sizes.unit,
      net_weight: data.sizes.net_weight,
      net_weight_unit: data.sizes.net_weight_unit,
      pack_size: data.sizes.pack_size,
    },
    data.description,
    data.subtitle,
    ctx.now_iso
  )
  return {
    product: {
      title: data.title.trim(),
      handle: data.handle,
      subtitle: data.subtitle.text.trim(),
      description: data.description.text.trim(),
      // Never published here: staff set prices, stock and lab data first and
      // publish through the normal product page.
      status: "draft",
      ...(images[0] ? { thumbnail: images[0].url } : {}),
      images,
      category_ids: data.category_id ? [data.category_id] : [],
      shipping_profile_id: ctx.shipping_profile_id,
      sales_channels: [{ id: ctx.sales_channel_id }],
      options: [{ title: "Size", values: titles }],
      variants: denominations.map((d, i) => ({
        title: titles[i],
        sku: `${data.handle}-${d}`,
        // Switched on once the variant is linked to its inventory item, as the
        // catalog sync does (otherwise Medusa adds a default item).
        manage_inventory: false,
        allow_backorder: false,
        options: { Size: titles[i] },
        // No prices: staff set them per size before publishing.
        prices: [],
        metadata: { denomination: d },
      })),
      metadata,
    },
    strain: {
      brands: data.brand_slug ? [data.brand_slug] : [],
      strain_type: data.strain_type,
      subcategory: data.subcategory,
      tier: data.tier,
    },
    stock: buildStockPlan(data.title.trim(), data.handle, data.sizes),
  }
}

// ---------------------------------------------------------------------------
// Existing product (widget)
// ---------------------------------------------------------------------------

export type ExistingSelections = {
  description: CopyChoice | null
  subtitle: CopyChoice | null
  overwrite_human_copy: boolean
  attributes: Partial<{
    brand: string
    strain_type: "indica" | "sativa" | "hybrid" | "cbd"
    subcategory: string
    tier: string
    net_weight: { value: number; unit: "g" | "fl oz" }
    pack_size: number
  }>
  // New photos to add to the gallery, each with its alt text.
  add_images: ImageInput[]
}

export type FieldChange = { field: string; before: unknown; after: unknown }

export type ExistingUpdate = {
  product: Record<string, unknown> | null
  strain: Record<string, unknown> | null
  changes: FieldChange[]
  skipped: Array<{ field: string; reason: string }>
}

export function buildExistingUpdate(
  current: ExistingProduct & { brands: string[] },
  sel: ExistingSelections,
  nowIso: string
): ExistingUpdate {
  const product: Record<string, unknown> = {}
  const strain: Record<string, unknown> = {}
  const changes: FieldChange[] = []
  const skipped: ExistingUpdate["skipped"] = []
  let metadata: Record<string, unknown> = { ...(current.metadata ?? {}) }

  if (sel.description) {
    let decision = decideCopyUpdate(current, sel.description, sel.subtitle, nowIso)
    if (decision.action === "skip" && sel.overwrite_human_copy) {
      // A person explicitly chose to replace the human-written copy: it is
      // stamped as edited, so no later automatic run replaces it either.
      decision = {
        action: "write",
        description: sel.description.text.trim(),
        ...(sel.subtitle ? { subtitle: sel.subtitle.text.trim() } : {}),
        metadata: {
          ...copyMetadata(current.metadata ?? {}, { text: sel.description.text, drafted: "" }, null, nowIso),
          subtitle_generated_hash: "kept",
        },
      }
    }
    if (decision.action === "skip") {
      skipped.push({
        field: "description",
        reason:
          decision.reason === "human_description"
            ? "The product has a human-written description; it was not replaced."
            : "The generated description was edited by a person since; it was not replaced.",
      })
    } else if (decision.action === "write") {
      if (decision.description !== undefined) {
        product.description = decision.description
        changes.push({ field: "description", before: current.description, after: decision.description })
      }
      if (decision.subtitle !== undefined) {
        product.subtitle = decision.subtitle
        changes.push({ field: "subtitle", before: current.subtitle, after: decision.subtitle })
      }
      metadata = { ...metadata, ...decision.metadata }
    }
  }

  if (!sel.description && sel.subtitle) {
    // Only the subtitle was ticked.
    const decision = decideSubtitleOnly(current, sel.subtitle, sel.overwrite_human_copy)
    if (decision.action === "skip") {
      skipped.push({ field: "subtitle", reason: "The product has a human-written subtitle; it was not replaced." })
    } else if (decision.action === "write") {
      product.subtitle = decision.subtitle
      changes.push({ field: "subtitle", before: current.subtitle, after: decision.subtitle })
      metadata.subtitle_generated_hash = decision.hash
    }
  }

  const attrs = sel.attributes
  if (attrs.net_weight) {
    changes.push({ field: "net_weight", before: current.metadata?.net_weight ?? null, after: attrs.net_weight.value })
    metadata.net_weight = attrs.net_weight.value
    metadata.net_weight_unit = attrs.net_weight.unit
  }
  if (attrs.pack_size) {
    changes.push({ field: "pack_size", before: current.metadata?.pack_size ?? null, after: attrs.pack_size })
    metadata.pack_size = attrs.pack_size
  }
  if (attrs.brand && !current.brands.includes(attrs.brand)) {
    strain.brands = [attrs.brand]
    changes.push({ field: "brand", before: current.brands, after: [attrs.brand] })
  }
  for (const key of ["strain_type", "subcategory", "tier"] as const) {
    const value = attrs[key]
    if (value && value !== current[key]) {
      strain[key] = value
      changes.push({ field: key, before: current[key], after: value })
    }
  }

  if (sel.add_images.length) {
    const existingUrls = new Set(current.images.map((i) => i.url))
    const added = sel.add_images
      .filter((img) => !existingUrls.has(img.url))
      .map((img) => ({ url: img.url, metadata: img.alt && img.alt.text.trim() ? altMetadata(img.alt) : {} }))
    if (added.length) {
      product.images = [...current.images.map((i) => ({ id: i.id, url: i.url, metadata: i.metadata ?? undefined })), ...added]
      changes.push({ field: "images", before: current.images.length, after: current.images.length + added.length })
    }
  }

  if (JSON.stringify(metadata) !== JSON.stringify(current.metadata ?? {})) {
    product.metadata = metadata
  }
  return {
    product: Object.keys(product).length ? product : null,
    strain: Object.keys(strain).length ? strain : null,
    changes,
    skipped,
  }
}
