import {
  toCatalogVariants,
  type CatalogCategory,
  type CatalogVariant,
  type NameSlug,
} from "@lib/data/catalog"
import { brandSlugsOf } from "./brand-slugs"
import {
  normalizeStrain,
  prettifySlug,
  ProductWithStrain,
  sortVariantsBySize,
  StrainType,
} from "@lib/util/strain"
import { labInfo, LabInfo, potencyOf, potencyStats, Stat } from "@lib/util/potency"
import { hasDeal } from "@lib/util/price-display"
import { productPhotoSize } from "@lib/util/product-photo"
import { metaValue } from "@lib/util/size-label"
import { HttpTypes } from "@medusajs/types"

/** Serializable product view shared by the product modal and the product page. */
export type DetailProduct = {
  id: string
  handle: string
  title: string
  /** Short line under the name (written by the product-copy lane). */
  subtitle: string | null
  description: string | null
  brand: string | null
  brandSlug: string | null
  brands: NameSlug[]
  productType: string | null
  /** "Single Pack / 2 g / 1 pk" or empty. */
  metaLine: string
  lineage: string | null
  /** Plain-language potency profile and consumption notes, when entered. */
  potencyProfile: string | null
  consumption: string | null
  strain: StrainType | null
  /** Stat tiles from real lab data only (empty when unknown). */
  stats: Stat[]
  lab: LabInfo
  featured: boolean
  onSale: boolean
  tier: string | null
  tierLabel: string | null
  subcategory: string | null
  effectsSource?: "staff" | "ai_suggested"
  effects: string[]
  terpenes: string[]
  flavors: string[]
  category: Pick<CatalogCategory, "handle" | "name"> | null
  /** `alt` is the staff-reviewed alt text from `image.metadata.alt` (listing assistant); the view falls back to the title. */
  images: { id: string; url: string; alt: string | null; naturalSize?: { width: number; height: number } | null }[]
  comparisons?: Record<string, string>
  variants: CatalogVariant[]
  currency: string
}

/** `image.metadata.alt`, trimmed and capped; null when staff never wrote one. */
const imageAlt = (image: { metadata?: Record<string, unknown> | null }) => {
  const alt = image.metadata?.alt
  return typeof alt === "string" && alt.trim() ? alt.trim().slice(0, 300) : null
}

const labels = (values?: string[] | null) =>
  (values ?? []).map((v) => prettifySlug(v)).filter(Boolean)

export const toDetailProduct = (
  product: ProductWithStrain & {
    categories?: HttpTypes.StoreProductCategory[] | null
    size_comparisons?: Record<string, string>
  },
  brandNames: Record<string, string>,
  currency: string
): DetailProduct => {
  const profile = product.strain_profile ?? null
  const brandSlugs = brandSlugsOf(profile?.brands)
  const brandSlug = brandSlugs[0] ?? null
  const brandName = (slug: string) => brandNames[slug] ?? prettifySlug(slug)
  const category = product.categories?.[0] ?? null
  const tier = profile?.tier && profile.tier !== "-" ? profile.tier : null
  const categoryTiers = ((category?.metadata ?? {}) as { tiers?: NameSlug[] })
    .tiers
  const subcategory =
    profile?.subcategory && profile.subcategory !== "-"
      ? profile.subcategory
      : null
  const nw = Number(metaValue(product.metadata, "net_weight"))
  const nwUnit = metaValue(product.metadata, "net_weight_unit")
  const pack = Number(metaValue(product.metadata, "pack_size"))
  const productTypeRaw = metaValue(product.metadata, "product_type")

  const variants: CatalogVariant[] = toCatalogVariants(
    product,
    sortVariantsBySize(product.variants ?? [])
  )

  const images = (product.images ?? [])
    .filter((i) => !!i.url)
    .map((i) => ({ id: i.id, url: i.url, alt: imageAlt(i), naturalSize: productPhotoSize(i.url, product.metadata) }))
  if (images.length === 0 && product.thumbnail) {
    images.push({ id: "thumbnail", url: product.thumbnail, alt: null, naturalSize: productPhotoSize(product.thumbnail, product.metadata) })
  }

  return {
    id: product.id,
    handle: product.handle,
    title: product.title,
    subtitle: product.subtitle?.trim() || null,
    description: product.description?.trim() || null,
    brand: brandSlug ? brandName(brandSlug) : null,
    brandSlug,
    brands: brandSlugs.map((slug) => ({ slug, name: brandName(slug) })),
    productType:
      typeof productTypeRaw === "string" && productTypeRaw.trim()
        ? prettifySlug(productTypeRaw)
        : null,
    metaLine: [
      subcategory ? prettifySlug(subcategory) : null,
      Number.isFinite(nw) && nw > 0
        ? `${nw}${typeof nwUnit === "string" && nwUnit ? ` ${nwUnit}` : ""}`
        : null,
      Number.isFinite(pack) && pack > 0 ? `${pack} pk` : null,
    ]
      .filter(Boolean)
      .join(" / "),
    lineage: profile?.lineage?.trim() || null,
    potencyProfile: profile?.potency_profile?.trim() || null,
    consumption: profile?.consumption?.trim() || null,
    strain: normalizeStrain(profile?.strain_type),
    stats: potencyStats(potencyOf(profile)),
    lab: labInfo(profile),
    featured: !!profile?.featured,
    onSale: hasDeal(variants),
    tier,
    tierLabel: tier
      ? categoryTiers?.find((t) => t.slug === tier)?.name ?? prettifySlug(tier)
      : null,
    subcategory: subcategory ? prettifySlug(subcategory) : null,
    effectsSource: profile?.effects_source === "ai_suggested" ? "ai_suggested" : "staff",
    effects: labels(profile?.effects),
    terpenes: labels(profile?.terpenes),
    flavors: labels(profile?.flavor_notes),
    category: category ? { handle: category.handle, name: category.name } : null,
    images,
    comparisons: currency === "usd" ? product.size_comparisons : undefined,
    variants,
    currency,
  }
}
