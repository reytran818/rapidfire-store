import type { ILockingModule, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { sizeLabel, type CatalogVocab, type SizeUnit, type VocabCategory } from "../../lib/ai/listing/catalog"
import type { ExistingProduct } from "../../lib/ai/listing/draft"
import type { CatalogEntry } from "../../lib/ai/listing/duplicates"
import { LISTING_ASSISTANT_MODULE } from "../../modules/listing-assistant"
import type ListingAssistantModuleService from "../../modules/listing-assistant/service"
import { STRAIN_MODULE } from "../../modules/strain"
import type StrainModuleService from "../../modules/strain/service"

// Read-only helpers shared by the listing assistant's workflows and routes.

export const AI_DISABLED_MESSAGE = "Set ANTHROPIC_API_KEY to enable the listing assistant."

export type GenerationRow = {
  id: string
  kind: "draft" | "group" | "group_run" | "feelings"
  status: "running" | "succeeded" | "failed" | "applied" | "discarded"
  created_by: string | null
  product_id: string | null
  batch_id: string | null
  idempotency_key?: string | null
  images: GenerationImage[] | null
  image_count: number
  model: string
  served_model: string | null
  prompt_version: string
  request_id: string | null
  write_request_id: string | null
  stop_reason: string | null
  refusal_category: string | null
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
  usage: unknown
  cost_usd: number
  reserved_usd: number
  price_table_date: string | null
  output: unknown
  write_output: unknown
  compliance: Record<string, unknown> | null
  error_code: string | null
  error: string | null
  applied_by: string | null
  applied_at: Date | string | null
  applied_product_id: string | null
  applied_action: string | null
  applied_changes: unknown
  warnings_reviewed_by: string | null
  warnings_reviewed_at: Date | string | null
  created_at: Date | string
}

export type GenerationImage = {
  file_id: string
  url: string | null
  file_name: string
  sha256_stored: string | null
  sha256_sent: string | null
  width: number | null
  height: number | null
  bytes_sent: number | null
}

export function listingService(container: { resolve: (key: string) => unknown }): ListingAssistantModuleService {
  return container.resolve(LISTING_ASSISTANT_MODULE) as ListingAssistantModuleService
}

export function strainService(container: { resolve: (key: string) => unknown }): StrainModuleService {
  return container.resolve(STRAIN_MODULE) as StrainModuleService
}

export function lockingOf(container: MedusaContainer): ILockingModule | null {
  try {
    return container.resolve(Modules.LOCKING) as ILockingModule
  } catch {
    return null
  }
}

export async function loadGeneration(container: MedusaContainer, id: string): Promise<GenerationRow> {
  const [row] = (await listingService(container).listListingGenerations({ id }, { take: 1 })) as unknown as GenerationRow[]
  if (!row) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Listing draft ${id} was not found`)
  }
  return row
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export type FileModule = {
  retrieveFile: (id: string) => Promise<{ id: string; url?: string | null }>
  getAsBuffer: (id: string) => Promise<Buffer>
  createFiles: (
    data: { filename: string; mimeType: string; content: string; access?: "public" | "private" }
  ) => Promise<{ id: string; url: string }>
  deleteFiles: (ids: string[] | string) => Promise<void>
}

export function fileModule(container: MedusaContainer): FileModule {
  return container.resolve(Modules.FILE) as unknown as FileModule
}

/**
 * The default local file provider answers http://localhost:9000/static/...
 * while this store's backend runs on another port (9100 locally) and serves
 * /static itself. Point such links at MEDUSA_BACKEND_URL so product images
 * load in development. Real storage (R2) returns its own public URLs.
 */
export function publicFileUrl(url: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!url) return null
  const backend = env.MEDUSA_BACKEND_URL?.trim().replace(/\/+$/, "")
  const local = "http://localhost:9000/static/"
  if (backend && url.startsWith(local) && !backend.startsWith("http://localhost:9000")) {
    return `${backend}/static/${url.slice(local.length)}`
  }
  return url
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

type Named = { slug?: unknown; name?: unknown }

function namedList(value: unknown): Array<{ slug: string; name: string }> {
  return Array.isArray(value)
    ? (value as Named[])
        .filter((v) => typeof v?.slug === "string" && typeof v?.name === "string")
        .map((v) => ({ slug: v.slug as string, name: v.name as string }))
    : []
}

function slugLabel(slug: string): string {
  return slug
    .split("-")
    .map((w) => (w.length <= 3 && /\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ")
}

type ProductRow = {
  id: string
  title: string
  handle: string
  status: string
  thumbnail: string | null
  categories?: Array<{ id: string; handle: string; name: string }> | null
  strain_profile?: { brands?: string[] | null; subcategory?: string | null; tier?: string | null } | null
}

/** Categories (with their subcategory/tier vocabularies) and brands. */
export async function loadCatalog(container: MedusaContainer): Promise<{ vocab: CatalogVocab; products: CatalogEntry[] }> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data: categories } = (await query.graph({
    entity: "product_category",
    fields: ["id", "handle", "name", "metadata", "parent_category_id"],
  })) as unknown as { data: Array<{ id: string; handle: string; name: string; metadata: Record<string, unknown> | null; parent_category_id: string | null }> }
  const { data: products } = (await query.graph({
    entity: "product",
    fields: [
      "id",
      "title",
      "handle",
      "status",
      "thumbnail",
      "categories.id",
      "categories.handle",
      "categories.name",
      "strain_profile.brands",
      "strain_profile.subcategory",
      "strain_profile.tier",
    ],
    pagination: { skip: 0, take: 100_000 },
  })) as unknown as { data: ProductRow[] }

  const brandNames = new Map<string, string>()
  const vocabCategories: VocabCategory[] = categories
    .filter((c) => !c.parent_category_id)
    .map((c) => {
      for (const b of namedList(c.metadata?.brands)) brandNames.set(b.slug, b.name)
      return {
        id: c.id,
        handle: c.handle,
        name: c.name,
        subcategories: namedList(c.metadata?.subcategories),
        tiers: namedList(c.metadata?.tiers),
      }
    })
  // Values already used on products count as vocabulary too.
  for (const p of products) {
    const category = vocabCategories.find((c) => p.categories?.some((pc) => pc.id === c.id))
    const sub = p.strain_profile?.subcategory
    if (category && sub && !category.subcategories.some((s) => s.slug === sub)) {
      category.subcategories.push({ slug: sub, name: slugLabel(sub) })
    }
    const tier = p.strain_profile?.tier
    if (category && tier && !category.tiers.some((t) => t.slug === tier)) {
      category.tiers.push({ slug: tier, name: slugLabel(tier) })
    }
    for (const b of p.strain_profile?.brands ?? []) {
      if (b && b !== "test" && !brandNames.has(b)) brandNames.set(b, slugLabel(b))
    }
  }
  return {
    vocab: {
      categories: vocabCategories,
      brands: [...brandNames].map(([slug, name]) => ({ slug, name })).sort((a, b) => a.slug.localeCompare(b.slug)),
    },
    products: products.map((p) => ({
      id: p.id,
      title: p.title,
      handle: p.handle,
      status: p.status,
      thumbnail: p.thumbnail,
      brands: p.strain_profile?.brands ?? [],
    })),
  }
}

/** Customer-facing size labels ("3.5 g", "1 oz", "3 units") in size order. */
export function sizeLabels(
  variants: Array<{ title: string; metadata: Record<string, unknown> | null }>,
  unit: unknown
): string[] {
  const u = typeof unit === "string" ? unit.trim().toLowerCase() : ""
  const known: SizeUnit | null = u === "oz" || u === "g" ? u : u === "unit" || u === "units" ? "unit" : null
  return variants
    .map((v) => {
      const d = Number(v.metadata?.denomination)
      return { d: Number.isFinite(d) && d > 0 ? d : null, title: v.title }
    })
    .sort((a, b) => (a.d ?? Infinity) - (b.d ?? Infinity))
    .map((v) => (known && v.d !== null ? sizeLabel(v.d, known) : v.title))
    .filter(Boolean)
}

export type LoadedExisting = ExistingProduct & { brands: string[]; profile_id: string | null; status: string }

export async function loadExistingProduct(
  container: MedusaContainer,
  productId: string,
  vocab: CatalogVocab
): Promise<LoadedExisting> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = (await query.graph({
    entity: "product",
    fields: [
      "id",
      "title",
      "handle",
      "status",
      "description",
      "subtitle",
      "metadata",
      "categories.id",
      "categories.handle",
      "categories.name",
      "images.id",
      "images.url",
      "images.metadata",
      "images.rank",
      "variants.title",
      "variants.metadata",
      "strain_profile.id",
      "strain_profile.brands",
      "strain_profile.strain_type",
      "strain_profile.subcategory",
      "strain_profile.tier",
    ],
    filters: { id: productId },
  })) as unknown as {
    data: Array<{
      id: string
      title: string
      handle: string
      status: string
      description: string | null
      subtitle: string | null
      metadata: Record<string, unknown> | null
      categories?: Array<{ id: string; handle: string; name: string }> | null
      images?: Array<{ id: string; url: string; metadata: Record<string, unknown> | null; rank?: number }> | null
      variants?: Array<{ title: string; metadata: Record<string, unknown> | null }> | null
      strain_profile?: {
        id: string
        brands?: string[] | null
        strain_type?: string | null
        subcategory?: string | null
        tier?: string | null
      } | null
    }>
  }
  const product = data[0]
  if (!product) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Product ${productId} was not found`)
  }
  const brands = product.strain_profile?.brands ?? []
  const brandSlug = brands[0] ?? null
  const category = product.categories?.[0] ?? null
  return {
    id: product.id,
    title: product.title,
    handle: product.handle,
    status: product.status,
    description: product.description,
    subtitle: product.subtitle,
    metadata: product.metadata ?? null,
    category: category ? { id: category.id, handle: category.handle, name: category.name } : null,
    brand: brandSlug ? { slug: brandSlug, name: vocab.brands.find((b) => b.slug === brandSlug)?.name ?? slugLabel(brandSlug) } : null,
    brands,
    strain_type: product.strain_profile?.strain_type ?? null,
    subcategory: product.strain_profile?.subcategory ?? null,
    tier: product.strain_profile?.tier ?? null,
    size_labels: sizeLabels(product.variants ?? [], product.metadata?.unit),
    images: [...(product.images ?? [])]
      .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
      .map((i) => ({ id: i.id, url: i.url, metadata: i.metadata ?? null })),
    profile_id: product.strain_profile?.id ?? null,
  }
}
