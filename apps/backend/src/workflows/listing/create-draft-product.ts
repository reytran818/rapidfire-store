import {
  createStep,
  createWorkflow,
  StepResponse,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { createProductsWorkflow } from "@medusajs/medusa/core-flows"
import { ensureStoreContext } from "../../lib/convex-catalog-sync"
import { buildCreateProduct, validateSharedPackSizes, type CreateProductPayload, type SizesInput, type StockPlan } from "../../lib/ai/listing/apply"
import { toMedusaHandle, variantTitle } from "../../lib/ai/listing/catalog"
import { checkCopy, hasBlock, sanitiseCopy, type CheckContext, type Violation } from "../../lib/ai/listing/compliance"
import { catalogNames, titleViolations, type WriterFacts } from "../../lib/ai/listing/draft"
import { findDuplicates, type DuplicateCandidate } from "../../lib/ai/listing/duplicates"
import { requireWarehouse } from "../../lib/store-bootstrap"
import { STRAIN_MODULE } from "../../modules/strain"
import { withReviewedDraftFeelings, withFeelingsWriteLock } from "../../lib/ai/feelings/write-guard"
import { verifiedFeelingsProvenance } from "../lab-data/suggest-feelings"
import { normaliseTermList } from "../../lib/lab-data/vocab"
import { reviewForRow } from "./review"
import { listingService, loadCatalog, loadGeneration, strainService, type GenerationRow } from "./shared"

// "Create as draft": staff reviewed (and maybe edited) the proposal; this
// creates an UNPUBLISHED product the way the catalog sync does (Size option,
// variant.metadata.denomination, default sales channel and shipping profile,
// strain profile link, inventory items in the store's model) with NO prices
// and every stock level at 0. Publishing stays a manual staff action after
// prices, stock and lab data are set. Lab data is never written here.

export type CreateDraftRequest = {
  generation_id: string
  actor_id: string | null
  title: string
  handle: string
  description: string
  subtitle: string
  category_id: string | null
  brand_slug: string | null
  strain_type: "indica" | "sativa" | "hybrid" | "cbd" | null
  subcategory: string | null
  tier: string | null
  effects?: string[]
  effects_source?: "staff" | "ai_suggested"
  effects_generation_id?: string
  sizes: SizesInput
  // Photos of this generation to put in the gallery, in order, with alt text.
  images: Array<{ file_id: string; alt_text: string | null }>
  acknowledge_flags: boolean
  acknowledge_duplicates: boolean
}

export class ListingReviewError extends MedusaError {
  violations: Violation[]
  duplicates: DuplicateCandidate[]
  constructor(type: string, message: string, extra: { violations?: Violation[]; duplicates?: DuplicateCandidate[] } = {}) {
    super(type, message)
    this.violations = extra.violations ?? []
    this.duplicates = extra.duplicates ?? []
  }
}

export type CheckedTexts = {
  description: string
  subtitle: string
  alts: Map<string, string>
  violations: Array<Violation & { field: string }>
}

/**
 * Staff text: sanitised, then checked. Blocks always refuse; flags refuse
 * unless acknowledged. Shared with apply-to-product.
 *
 * The title is checked on its own first (checkTitle, every rule). A title
 * being SAVED (new product) is refused on a block, and its flags (a
 * candy-sounding or branded strain name) need the acknowledgement like any
 * flag. An existing product's title (not saved here) is only used for
 * masking. Either way the title is masked in the copy at its first
 * occurrence only, and only when it has no block; its numbers never count as
 * facts. `names` are catalog names that already exist (catalogNames).
 */
export function checkStaffTexts(input: {
  facts: WriterFacts
  extra_facts: Record<string, unknown>
  names: string[]
  title: { text: string; saved: boolean }
  strain_type: string | null
  description: string | null
  subtitle: string | null
  alts: Array<{ key: string; text: string }>
  acknowledge_flags: boolean
}): CheckedTexts {
  const violations: CheckedTexts["violations"] = []
  const titleCheck = titleViolations(input.title.text, input.names, input.strain_type)
  if (input.title.saved) {
    violations.push(...titleCheck.map((v) => ({ ...v, field: "title" })))
  }
  const ctx: CheckContext = {
    facts: { ...(input.facts as Record<string, unknown>), ...input.extra_facts },
    names: input.names,
    title: hasBlock(titleCheck) ? null : input.title.text,
    cbd_type: input.strain_type === "cbd",
    source: "staff",
  }
  const description = input.description === null ? "" : sanitiseCopy(input.description)
  const subtitle = input.subtitle === null ? "" : sanitiseCopy(input.subtitle)
  if (input.description !== null) {
    if (!description) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "The description is empty.")
    }
    violations.push(...checkCopy(description, "description", ctx).map((v) => ({ ...v, field: "description" })))
  }
  if (input.subtitle !== null && subtitle) {
    violations.push(...checkCopy(subtitle, "subtitle", ctx).map((v) => ({ ...v, field: "subtitle" })))
  }
  const alts = new Map<string, string>()
  for (const alt of input.alts) {
    const text = sanitiseCopy(alt.text)
    if (!text) continue
    alts.set(alt.key, text)
    violations.push(...checkCopy(text, "alt_text", ctx).map((v) => ({ ...v, field: `alt_text:${alt.key}` })))
  }
  if (hasBlock(violations)) {
    throw new ListingReviewError(
      MedusaError.Types.INVALID_DATA,
      `The ${violations.some((v) => v.field === "title" && v.severity === "block") ? "title or copy" : "copy"} breaks the store's compliance rules: ${violations
        .filter((v) => v.severity === "block")
        .map((v) => `"${v.match}" (${v.field}: ${v.message})`)
        .join("; ")}`,
      { violations }
    )
  }
  if (violations.length && !input.acknowledge_flags) {
    throw new ListingReviewError(
      MedusaError.Types.NOT_ALLOWED,
      `Please confirm the flagged wording is backed by the label or a certificate: ${violations
        .map((v) => `"${v.match}" (${v.field})`)
        .join("; ")}`,
      { violations }
    )
  }
  return { description, subtitle, alts, violations }
}

function validSizes(sizes: SizesInput): number[] {
  const list = [...new Set(sizes.denominations)].sort((a, b) => a - b)
  if (!list.length || list.length > 12 || list.some((d) => !(d > 0) || d > 1000)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Choose between 1 and 12 sizes, each greater than 0.")
  }
  if (sizes.unit === "unit" && list.some((d) => !Number.isInteger(d))) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Unit sizes must be whole numbers.")
  }
  validateSharedPackSizes(sizes)
  return list
}

/**
 * The checks every new draft goes through, whether it came from a photo reading or was typed by hand: a clean title
 * and URL-safe handle, a handle nobody uses, no unconfirmed near-duplicate, a known category, a slug brand and a
 * valid size list. Throws; returns the cleaned values.
 */
export function checkDraftIdentity(
  input: Pick<CreateDraftRequest, "title" | "handle" | "brand_slug" | "category_id" | "sizes" | "acknowledge_duplicates">,
  vocab: { categories: Array<{ id: string }> },
  catalog: Parameters<typeof findDuplicates>[1]
): { title: string; handle: string; denominations: number[] } {
  const title = input.title.replace(/\s+/g, " ").trim()
  if (!title || title.length > 200) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "The title must be 1 to 200 characters.")
  }
  const handle = input.handle.trim()
  if (!handle || toMedusaHandle(handle) !== handle || handle.length > 120) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "The handle must be lowercase letters, numbers and dashes.")
  }
  const taken = catalog.find((p) => p.handle === handle)
  if (taken) {
    throw new ListingReviewError(MedusaError.Types.DUPLICATE_ERROR, `The handle "${handle}" is already used by "${taken.title}".`, {
      duplicates: findDuplicates({ title, handle, brand_slug: input.brand_slug }, catalog),
    })
  }
  const duplicates = findDuplicates({ title, handle, brand_slug: input.brand_slug }, catalog)
  if (duplicates.length && !input.acknowledge_duplicates) {
    throw new ListingReviewError(
      MedusaError.Types.CONFLICT,
      `This product may already exist: ${duplicates.map((d) => `"${d.title}" (${d.handle})`).join(", ")}. Update it instead, or confirm it is a different product.`,
      { duplicates }
    )
  }
  if (input.category_id && !vocab.categories.some((c) => c.id === input.category_id)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Unknown category.")
  }
  if (input.brand_slug && toMedusaHandle(input.brand_slug) !== input.brand_slug) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "The brand must be a slug (lowercase letters, numbers and dashes).")
  }
  const denominations = validSizes(input.sizes)
  return { title, handle, denominations }
}

type Prepared = {
  product: CreateProductPayload
  strain: Record<string, unknown>
  stock: StockPlan
  violations: CheckedTexts["violations"]
  changes: Array<{ field: string; before: unknown; after: unknown }>
}

export async function prepareDraftProduct(
  container: MedusaContainer,
  input: CreateDraftRequest,
  row: GenerationRow
): Promise<Prepared> {
  if (row.kind !== "draft" || row.status !== "succeeded") {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      row.status === "applied" ? "This draft was already saved." : "This draft cannot be saved (it failed or was discarded)."
    )
  }
  if (row.product_id) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This draft was made for an existing product; apply it there instead.")
  }
  const review = await reviewForRow(container, row, null)
  if (!review) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "The stored reading could not be used. Generate the listing again.")
  }
  const { title, handle, denominations } = checkDraftIdentity(input, review.vocab, review.catalog)

  const photos = new Map((row.images ?? []).map((img, i) => [img.file_id, { ...img, index: i + 1 }]))
  for (const img of input.images) {
    if (!photos.has(img.file_id)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "A gallery photo is not one of this draft's photos.")
    }
  }

  // Only names the catalog already has are masked: a brand the store knows,
  // the chosen category, a tier label from that category. Never the title.
  const category = review.vocab.categories.find((c) => c.id === input.category_id) ?? null
  const names = catalogNames(
    {
      brand: review.vocab.brands.find((b) => b.slug === input.brand_slug)?.name ?? null,
      category: category?.name ?? null,
      tier_label: category?.tiers.find((t) => t.slug === input.tier)?.name ?? null,
    },
    review.vocab
  )
  const checked = checkStaffTexts({
    facts: review.draft.writer_facts,
    extra_facts: {
      staff_sizes: denominations.map((d) => variantTitle(d, input.sizes.unit)),
      net_weight: input.sizes.net_weight,
      pack_size: input.sizes.pack_size,
    },
    names,
    title: { text: title, saved: true },
    strain_type: input.strain_type,
    description: input.description,
    subtitle: input.subtitle,
    alts: input.images.filter((i) => i.alt_text).map((i) => ({ key: i.file_id, text: i.alt_text as string })),
    acknowledge_flags: input.acknowledge_flags,
  })

  const draftAlt = (fileId: string) =>
    review.draft.alt_texts.find((a) => a.image === photos.get(fileId)?.index)?.text ?? ""
  const store = await ensureStoreContext(container)
  const built = buildCreateProduct(
    {
      title,
      handle,
      description: { text: checked.description, drafted: review.draft.description.text },
      subtitle: { text: checked.subtitle, drafted: review.draft.subtitle.text },
      category_id: input.category_id,
      brand_slug: input.brand_slug,
      strain_type: input.strain_type,
      subcategory: input.subcategory,
      tier: input.tier,
      sizes: { ...input.sizes, denominations },
      images: input.images.map((img) => ({
        url: photos.get(img.file_id)!.url as string,
        alt: checked.alts.has(img.file_id) ? { text: checked.alts.get(img.file_id) as string, drafted: draftAlt(img.file_id) } : null,
      })),
    },
    { sales_channel_id: store.salesChannelId, shipping_profile_id: store.shippingProfileId, now_iso: new Date().toISOString() }
  )
  if (input.effects?.length) {
    const effects = normaliseTermList("effects", input.effects).terms
    const provenance = await verifiedFeelingsProvenance(container, {
      terms: effects, source: input.effects_source, suggestion_id: input.effects_generation_id,
      generation_id: input.generation_id,
      facts: { title, strain_type: input.strain_type, brand: input.brand_slug, category: category?.name ?? null, lineage: null, subcategory: input.subcategory },
    })
    Object.assign(built.strain, { effects, ...provenance, effects_suggested_at: provenance.effects_suggested_at ? new Date(provenance.effects_suggested_at) : null })
  }
  return {
    ...built,
    violations: checked.violations,
    changes: [
      { field: "title", before: null, after: built.product.title },
      { field: "handle", before: null, after: built.product.handle },
      { field: "description", before: null, after: built.product.description },
      { field: "subtitle", before: null, after: built.product.subtitle },
      { field: "sizes", before: null, after: built.product.options[0].values },
      { field: "images", before: null, after: built.product.images.length },
      { field: "strain_profile", before: null, after: built.strain },
    ],
  }
}

export const validateListingDraftProductStep = createStep(
  "validate-listing-draft-product",
  async (input: CreateDraftRequest, { container }) => {
    const row = await loadGeneration(container, input.generation_id)
    const prepared = await prepareDraftProduct(container, input, row)
    if (prepared.product.status !== "draft") {
      // Belt and braces: nothing in this feature ever publishes.
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "The listing assistant only creates draft products.")
    }
    return new StepResponse(prepared)
  }
)

export const createListingStrainProfileStep = createStep(
  "create-listing-strain-profile",
  async (input: { product_id: string; generation_id: string; strain: Record<string, unknown> }, { container }) => {
    const outcome = await withReviewedDraftFeelings(container, input, async () => {
      const service = strainService(container)
      const profile = (await service.createStrainProfiles(input.strain as never)) as unknown as { id: string }
      const link = container.resolve(ContainerRegistrationKeys.LINK)
      await link.create({
        [Modules.PRODUCT]: { product_id: input.product_id },
        [STRAIN_MODULE]: { strain_profile_id: profile.id },
      })
      return { profile_id: profile.id, product_id: input.product_id }
    })
    return new StepResponse({ profile_id: outcome.profile_id }, outcome)
  },
  async (created, { container }) => {
    if (!created) return
    await withFeelingsWriteLock(container, async () => {
      const link = container.resolve(ContainerRegistrationKeys.LINK)
      await link
        .dismiss({
          [Modules.PRODUCT]: { product_id: created.product_id },
          [STRAIN_MODULE]: { strain_profile_id: created.profile_id },
        })
        .catch(() => undefined)
      await strainService(container).deleteStrainProfiles(created.profile_id)
    })
  }
)

type InventoryUndo = { item_ids: string[]; links: Array<Record<string, unknown>>; variant_ids: string[] }

export const createListingInventoryStep = createStep(
  "create-listing-inventory",
  async (input: { product_id: string; stock: StockPlan }, { container }) => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const link = container.resolve(ContainerRegistrationKeys.LINK)
    const inventory = container.resolve(Modules.INVENTORY)
    const products = container.resolve(Modules.PRODUCT)
    const warehouse = await requireWarehouse(container)
    const skus = input.stock.items.map((i) => i.sku)
    const { data: existing } = (await query.graph({
      entity: "inventory_item",
      fields: ["id", "sku", "metadata"],
      filters: { sku: skus },
    })) as unknown as { data: Array<{ id: string; sku: string; metadata?: Record<string, unknown> | null }> }
    for (const item of existing) {
      const planned = input.stock.items.find((i) => i.sku === item.sku)
      if ((item.metadata?.stock_unit ?? null) !== (planned?.stock_unit ?? null)) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, `The stock unit of ${item.sku} differs from this draft. Use a new handle or review the existing inventory pool.`)
      }
    }
    const bySku = new Map(existing.map((i) => [i.sku, i.id]))
    const toCreate = input.stock.items.filter((i) => !bySku.has(i.sku))
    const created = toCreate.length
      ? ((await inventory.createInventoryItems(
          toCreate.map((i) => ({ sku: i.sku, title: i.title, requires_shipping: true, ...(i.stock_unit ? { metadata: { stock_unit: i.stock_unit } } : {}) }))
        )) as unknown as Array<{ id: string; sku: string }>)
      : []
    created.forEach((item, i) => bySku.set(toCreate[i].sku, item.id))
    if (created.length) {
      // Levels exist but hold nothing: staff enter stock before publishing.
      await inventory.createInventoryLevels(
        created.map((item) => ({ inventory_item_id: item.id, location_id: warehouse.id, stocked_quantity: 0 }))
      )
    }
    const { data: variants } = (await query.graph({
      entity: "product_variant",
      fields: ["id", "sku"],
      filters: { product_id: input.product_id },
    })) as unknown as { data: Array<{ id: string; sku: string | null }> }
    const variantBySku = new Map(variants.map((v) => [v.sku, v.id]))
    const links = input.stock.links
      .filter((l) => variantBySku.has(l.variant_sku) && bySku.has(l.item_sku))
      .map((l) => ({
        [Modules.PRODUCT]: { variant_id: variantBySku.get(l.variant_sku) as string },
        [Modules.INVENTORY]: { inventory_item_id: bySku.get(l.item_sku) as string },
        data: { required_quantity: l.required_quantity },
      }))
    if (links.length) {
      await link.create(links)
    }
    const variantIds = links.map((l) => l[Modules.PRODUCT].variant_id)
    if (variantIds.length) {
      await products.updateProductVariants({ id: variantIds }, { manage_inventory: true })
    }
    const undo: InventoryUndo = {
      item_ids: created.map((c) => c.id),
      links: links.map(({ data: _data, ...rest }) => rest),
      variant_ids: variantIds,
    }
    return new StepResponse({ items: input.stock.items.length, created: created.length, linked: links.length }, undo)
  },
  async (undo, { container }) => {
    if (!undo) return
    const link = container.resolve(ContainerRegistrationKeys.LINK)
    if (undo.links.length) {
      await link.dismiss(undo.links as never).catch(() => undefined)
    }
    if (undo.item_ids.length) {
      await container.resolve(Modules.INVENTORY).deleteInventoryItems(undo.item_ids)
    }
  }
)

export const markListingGenerationAppliedStep = createStep(
  "mark-listing-generation-applied",
  async (
    input: {
      generation_id: string
      actor_id: string | null
      product_id: string
      action: "created_draft" | "updated_existing"
      changes: unknown
      violations?: unknown
    },
    { container }
  ) => {
    const service = listingService(container)
    const [before] = (await service.listListingGenerations({ id: input.generation_id }, { take: 1 })) as unknown as GenerationRow[]
    await service.updateListingGenerations({
      id: input.generation_id,
      status: "applied",
      applied_by: input.actor_id,
      applied_at: new Date(),
      applied_product_id: input.product_id,
      applied_action: input.action,
      applied_changes: { changes: input.changes, acknowledged_flags: input.violations ?? [] },
    } as never)
    return new StepResponse({ generation_id: input.generation_id }, { id: input.generation_id, status: before?.status ?? "succeeded" })
  },
  async (previous, { container }) => {
    if (!previous) return
    await listingService(container).updateListingGenerations({
      id: previous.id,
      status: previous.status,
      applied_by: null,
      applied_at: null,
      applied_product_id: null,
      applied_action: null,
      applied_changes: null,
    } as never)
  }
)

export const listingCreateDraftProductWorkflow = createWorkflow("listing-create-draft-product", (input: CreateDraftRequest) => {
  const prepared = validateListingDraftProductStep(input)
  const productsInput = transform({ prepared }, ({ prepared }) => ({ products: [prepared.product] }))
  const products = createProductsWorkflow.runAsStep({ input: productsInput as never })
  const productId = transform({ products }, ({ products }) => (products as Array<{ id: string }>)[0].id)
  const profileInput = transform({ productId, prepared, input }, ({ productId, prepared, input }) => ({
    product_id: productId,
    generation_id: input.generation_id,
    strain: prepared.strain,
  }))
  createListingStrainProfileStep(profileInput)
  const stockInput = transform({ productId, prepared }, ({ productId, prepared }) => ({
    product_id: productId,
    stock: prepared.stock,
  }))
  const stock = createListingInventoryStep(stockInput)
  const markInput = transform({ productId, prepared, input }, ({ productId, prepared, input }) => ({
    generation_id: input.generation_id,
    actor_id: input.actor_id,
    product_id: productId,
    action: "created_draft" as const,
    changes: prepared.changes,
    violations: prepared.violations,
  }))
  markListingGenerationAppliedStep(markInput)
  const result = transform({ productId, stock }, ({ productId, stock }) => ({ product_id: productId, inventory: stock }))
  return new WorkflowResponse(result)
})

// ---------------------------------------------------------------------------
// Draft typed by hand (no photos, no AI key)
// ---------------------------------------------------------------------------

export type ManualDraftRequest = Omit<CreateDraftRequest, "generation_id" | "images" | "effects" | "effects_source" | "effects_generation_id">

/** The facts the compliance check judges staff-typed copy against, when there is no label reading. */
export function manualWriterFacts(input: {
  title: string
  brand: string | null
  category: string | null
  tier_label: string | null
  strain_type: string | null
  sizes: string[]
}): WriterFacts {
  return {
    title: input.title,
    brand: input.brand,
    category: input.category,
    format: input.category ?? "",
    tier_label: input.tier_label,
    strain_type: input.strain_type,
    package_size: null,
    sizes: input.sizes,
    photos: [],
  }
}

/**
 * A correctly shaped draft from typed fields: the same checks, compliance screen and builder as a photo draft
 * (Size option, variant.metadata.denomination, shared-pool or per-size inventory plan, strain profile with brand and
 * type only), so core product import's gaps do not matter. No photos here (add them on the product page), no prices,
 * no stock, never published, never lab data.
 */
export async function prepareManualDraft(container: MedusaContainer, input: ManualDraftRequest): Promise<Prepared> {
  const { vocab, products } = await loadCatalog(container)
  const { title, handle, denominations } = checkDraftIdentity(input, vocab, products)
  const category = vocab.categories.find((c) => c.id === input.category_id) ?? null
  const brandName = vocab.brands.find((b) => b.slug === input.brand_slug)?.name ?? null
  const tierLabel = category?.tiers.find((t) => t.slug === input.tier)?.name ?? null
  const sizeTitles = denominations.map((d) => variantTitle(d, input.sizes.unit))
  const facts = manualWriterFacts({ title, brand: brandName, category: category?.name ?? null, tier_label: tierLabel, strain_type: input.strain_type, sizes: sizeTitles })
  const checked = checkStaffTexts({
    facts,
    extra_facts: { staff_sizes: sizeTitles, net_weight: input.sizes.net_weight, pack_size: input.sizes.pack_size },
    names: catalogNames({ brand: brandName, category: category?.name ?? null, tier_label: tierLabel }, vocab),
    title: { text: title, saved: true },
    strain_type: input.strain_type,
    description: input.description,
    subtitle: input.subtitle,
    alts: [],
    acknowledge_flags: input.acknowledge_flags,
  })
  const store = await ensureStoreContext(container)
  const built = buildCreateProduct(
    {
      title,
      handle,
      // Typed by staff: nothing was drafted by the assistant, so the text counts as human-written.
      description: { text: checked.description, drafted: "" },
      subtitle: { text: checked.subtitle, drafted: "" },
      category_id: input.category_id,
      brand_slug: input.brand_slug,
      strain_type: input.strain_type,
      subcategory: input.subcategory,
      tier: input.tier,
      sizes: { ...input.sizes, denominations },
      images: [],
    },
    { sales_channel_id: store.salesChannelId, shipping_profile_id: store.shippingProfileId, now_iso: new Date().toISOString() }
  )
  if (built.product.status !== "draft") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Only draft products are created here.")
  }
  return {
    ...built,
    violations: checked.violations,
    changes: [
      { field: "title", before: null, after: built.product.title },
      { field: "handle", before: null, after: built.product.handle },
      { field: "sizes", before: null, after: built.product.options[0].values },
    ],
  }
}

export const validateManualDraftStep = createStep("validate-manual-draft", async (input: ManualDraftRequest, { container }) => {
  return new StepResponse(await prepareManualDraft(container, input))
})

export const listingCreateManualDraftWorkflow = createWorkflow("listing-create-manual-draft", (input: ManualDraftRequest) => {
  const prepared = validateManualDraftStep(input)
  const productsInput = transform({ prepared }, ({ prepared }) => ({ products: [prepared.product] }))
  const products = createProductsWorkflow.runAsStep({ input: productsInput as never })
  const productId = transform({ products }, ({ products }) => (products as Array<{ id: string }>)[0].id)
  // The same strain-profile step as a photo draft; "manual" stands in for the generation id (no feelings are written).
  const profileInput = transform({ productId, prepared }, ({ productId, prepared }) => ({
    product_id: productId,
    generation_id: "manual",
    strain: prepared.strain,
  }))
  createListingStrainProfileStep(profileInput)
  const stockInput = transform({ productId, prepared }, ({ productId, prepared }) => ({ product_id: productId, stock: prepared.stock }))
  const stock = createListingInventoryStep(stockInput)
  const result = transform({ productId, stock }, ({ productId, stock }) => ({ product_id: productId, inventory: stock }))
  return new WorkflowResponse(result)
})
