import "server-only"

import { brandEntriesOf, brandKey, brandSlugsOf } from "@lib/util/brand-slugs"
import { catalogFeelings } from "@lib/util/feelings"
import { isNewProduct, listedAt, sortNewestFirst } from "@lib/util/new-products"
import { getNewWindowDays } from "./shop-info"

import { sdk } from "@lib/config"
import { productQueryTags } from "@lib/revalidation/catalog"
import {
  isVariantPurchasable,
  knownPercent,
  normalizeStrain,
  prettifySlug,
  ProductWithStrain,
  sortVariantsBySize,
  StrainType,
} from "@lib/util/strain"
import { potencyLine, potencyOf } from "@lib/util/potency"
import { priceDisplay, hasDeal } from "@lib/util/price-display"
import { productPhotoSize } from "@lib/util/product-photo"
import { heroImageSize, type HeroImageSize } from "@lib/util/hero-image-size"
import { metaValue, sizeLabel } from "@lib/util/size-label"
import { HttpTypes } from "@medusajs/types"
import { cache } from "react"
import { indexMemo } from "./catalog-memo"
import { getRegion } from "./regions"

/**
 * Trimmed, serializable view of a product used by every listing surface
 * (store, category, home rails, related products). Built from one cheap
 * `/store/products?fields=*strain_profile` crawl so filters and sorts can
 * run client-side without a search index.
 */
export type CatalogVariant = {
  id: string
  title: string
  /** Display size, e.g. "3.5 g", "1 oz", "3 units". */
  label: string
  /** The size staff flagged as popular (variant.metadata.popular); false when nothing is flagged. */
  popular: boolean
  /** Medusa's calculated price: what the bag and checkout charge (the sale price when a sale price list applies). */
  price: number
  /** Medusa's original price, struck through; set only when it is above `price`. */
  originalPrice: number | null
  /** Units left; null when stock is not tracked. */
  stock: number | null
  purchasable: boolean
}

export type CatalogItem = {
  id: string
  handle: string
  title: string
  thumbnail: string | null
  /** The thumbnail is a recorded transparent cut-out (product_photo_dimensions names this URL); else the original studio photo. */
  photoCutout?: boolean
  /** When the product went on sale: its first publish date, else its creation date (see `listedAt`). */
  listedAt: string
  brand: string | null
  brandSlug: string | null
  /** Every brand on the product (collaborations list all of them). */
  brands: { slug: string; name: string }[]
  /** Short description line shown by the product page when present. */
  productType: string | null
  /** "3.5 g", "600 mg" from product metadata, when set. */
  netWeight: string | null
  packSize: number | null
  /** "Single Pack / 2 g / 1 pk": the tile's meta line, empty when nothing is set. */
  metaLine: string
  category: { handle: string; name: string } | null
  strain: StrainType | null
  tier: string | null
  tierLabel: string | null
  format: string | null
  formatLabel: string | null
  feelings?: string[]
  feelingsSource?: "staff" | "ai_suggested"
  lineage: string | null
  thc: number | null
  cbd: number | null
  /** Tile potency line ("75% THC"), empty when no real lab data. */
  potency: string
  minPrice: number | null
  maxPrice: number | null
  currency: string
  sizes: string[]
  variants: CatalogVariant[]
  /** One of the most recently added products. */
  isNew: boolean
  onSale: boolean
  soldOut: boolean
  featured: boolean
}

/**
 * What a catalog card (ProductTile, a client component) reads of a product. Listing pages and /api/catalog send only
 * these keys to the browser (lib/util/catalog-page-build.ts `toCardItem`, `CARD_ITEM_KEYS`): the filters, sorts and
 * facets run on the server, so lineage, lab numbers, feelings, price ranges, dates and category data never need to
 * travel with a tile (speed lane: they were most of a listing's page data). A new tile read needs its key added to both.
 */
export type CardItem = Pick<
  CatalogItem,
  | "id" | "handle" | "title" | "thumbnail" | "photoCutout" | "brand" | "brands" | "tierLabel" | "strain" | "potency"
  | "currency" | "soldOut" | "variants" | "onSale" | "featured" | "tier"
>

export type NameSlug = { name: string; slug: string }

export type CatalogCategory = {
  id: string
  name: string
  handle: string
  description: string | null
  /** The original store's tagline ("Wide Lush Strains"). */
  highlight: string | null
  heroImage: string | null
  /** The band picture's real size (`hero_image_dimensions`, only while it names `heroImage`). */
  heroImageSize: HeroImageSize | null
  count: number
  parentId: string | null
  /** Tier order is the order the original shows its carousels in. */
  tiers: NameSlug[]
  subcategories: NameSlug[]
  brands: NameSlug[]
}

export type CatalogMeta = {
  categories: CatalogCategory[]
  brandNames: Record<string, string>
  /** Every brand named in the categories' brand metadata, A to Z. */
  brands: NameSlug[]
}

const PAGE_SIZE = 100

const LIST_FIELDS = [
  "id",
  "handle",
  "title",
  "thumbnail",
  "created_at",
  "*strain_profile",
  "*categories",
  "variants.id",
  "variants.title",
  "variants.manage_inventory",
  "variants.allow_backorder",
  "+variants.inventory_quantity",
  // The whole variant relation: Medusa's store product route silently drops an explicit variant metadata field
  // (not in its allowed fields), and the card needs the public `denomination` and staff `popular` keys (tech-debt 48).
  "*variants",
  "+metadata",
  "*variants.calculated_price",
].join(",")

type CatalogProduct = ProductWithStrain & {
  categories?: HttpTypes.StoreProductCategory[] | null
}

/**
 * One listing's products (the whole catalog, or one category) in ONE lean request: GET /store/catalog-cards returns
 * only the facts a card and the listing filters read (backend lib/catalog-cards/cards.ts), with the same publication,
 * sales channel, anonymous region pricing and whole-line stock rules as /store/products. It replaced a crawl of
 * /store/products?limit=100 pages (about 500 KB each, every category's metadata repeated on every product), which made
 * a cold category or brand page wait for several slow reads (speed lane, DECISIONS.md "Listings read one lean catalog
 * response"). Same cache tags and lifetime as the crawl it replaced. Category metadata (tier names) is joined here
 * from the category list the page already reads.
 */
type CardsResponse = { products: (Omit<CatalogProduct, "categories"> & { categories?: { id: string; handle: string; name: string }[] })[]; count: number }

const fetchPage = (
  regionId: string,
  offset: number,
  categoryId?: string,
  limit: number = PAGE_SIZE,
  newestFirst = false
): Promise<{ products: CatalogProduct[]; count: number }> =>
  sdk.client.fetch(`/store/products`, {
    method: "GET",
    query: {
      limit,
      offset,
      region_id: regionId,
      fields: LIST_FIELDS,
      ...(newestFirst ? { order: "-created_at" } : {}),
      ...(categoryId ? { category_id: [categoryId] } : {}),
    },
    next: { revalidate: 60, tags: categoryId ? productQueryTags({ category_id: categoryId }) : ["catalog:all", "catalog:list", "home", "search-snapshot", "sitemap"] },
    cache: "force-cache",
  })

/** Products per lean listing page; several pages are read at once (see crawl). */
const CARDS_PAGE = 150
const CARDS_CONCURRENCY = 4

const fetchCards = (regionId: string, offset: number, categoryId?: string): Promise<CardsResponse> =>
  sdk.client.fetch<CardsResponse>(`/store/catalog-cards`, {
    method: "GET",
    query: { region_id: regionId, offset, limit: CARDS_PAGE, ...(categoryId ? { category_id: categoryId } : {}) },
    next: { revalidate: 60, tags: categoryId ? productQueryTags({ category_id: categoryId }) : ["catalog:all", "catalog:list", "home", "search-snapshot", "sitemap"] },
    cache: "force-cache",
  })

/**
 * The listing in pages of CARDS_PAGE, the first alone (it gives the size), the rest CARDS_CONCURRENCY at a time: on a
 * loaded backend several small reads each stay inside the per-read bound where one large read would not (measured with
 * a slowed backend: the whole catalog in one read ran past 8 s and the brand pages degraded).
 */
const crawl = async (regionId: string, categoryId?: string): Promise<CardsResponse> => {
  const first = await fetchCards(regionId, 0, categoryId)
  const offsets: number[] = []
  for (let at = CARDS_PAGE; at < first.count; at += CARDS_PAGE) offsets.push(at)
  const rest: CardsResponse[] = []
  for (let i = 0; i < offsets.length; i += CARDS_CONCURRENCY) {
    rest.push(...(await Promise.all(offsets.slice(i, i + CARDS_CONCURRENCY).map((o) => fetchCards(regionId, o, categoryId)))))
  }
  const seen = new Set<string>()
  const products = [first, ...rest].flatMap((page) => page.products).filter((p) => !seen.has(p.id) && !!seen.add(p.id))
  return { products, count: products.length }
}

const withCategoryTiers = ({ products }: CardsResponse, meta: CatalogMeta): CatalogProduct[] => {
  const tiersOf = new Map(meta.categories.map((c) => [c.id, c.tiers]))
  return products.map((p) => ({
    ...p,
    categories: (p.categories ?? []).map((c) => ({ ...c, metadata: { tiers: tiersOf.get(c.id) ?? [] } })),
  })) as unknown as CatalogProduct[]
}

export const getCatalogMeta = cache(async (): Promise<CatalogMeta> => {
  const { product_categories } = await sdk.client.fetch<{
    product_categories: HttpTypes.StoreProductCategory[]
  }>("/store/product-categories", {
    method: "GET",
    query: {
      limit: 100,
      fields: "id,name,handle,description,parent_category_id,+metadata",
    },
    next: { revalidate: 300, tags: ["catalog:all", "categories"] },
    cache: "force-cache",
  })

  const brandNames: Record<string, string> = {}
  const categories = product_categories.map((category) => {
    const meta = (category.metadata ?? {}) as {
      hero_image?: string
      hero_image_dimensions?: unknown
      highlight?: string
      brands?: NameSlug[]
      tiers?: NameSlug[]
      subcategories?: NameSlug[]
    }
    const list = (v?: NameSlug[]) =>
      Array.isArray(v) ? v.filter((x) => x?.slug && x?.name) : []
    list(meta.brands).forEach((b) => {
      const key = brandKey(b.slug)
      if (key) brandNames[key] = b.name
    })
    return {
      id: category.id,
      name: category.name,
      handle: category.handle,
      description: category.description || null,
      highlight: meta.highlight || null,
      heroImage: meta.hero_image ?? null,
      heroImageSize: heroImageSize(meta.hero_image, meta.hero_image_dimensions),
      count: 0,
      parentId: category.parent_category_id ?? null,
      tiers: list(meta.tiers),
      subcategories: list(meta.subcategories),
      brands: brandEntriesOf(list(meta.brands)),
    }
  })

  const brands = Object.entries(brandNames)
    .map(([slug, name]) => ({ slug, name }))
    .sort((a, b) => a.name.localeCompare(b.name))

  return { categories, brandNames, brands }
})

/**
 * Prices come only from Medusa's `calculated_price` (see `priceDisplay`): the
 * sale price is what the bag and checkout charge, the regular price is struck
 * through when it is higher. A sale is a Medusa price list of type "sale"
 * (admin: Pricing -> price lists); `variant.metadata.sale_price` is legacy
 * import data and is never read here.
 */
export const toCatalogVariants = (
  product: Pick<CatalogProduct, "metadata">,
  variants: HttpTypes.StoreProductVariant[]
): CatalogVariant[] => {
  const unit = metaValue(product.metadata, "unit")
  const priced = variants.flatMap((v) => {
    const display = priceDisplay(v.calculated_price)
    return display ? [{ v, display }] : []
  })
  const mapped = priced.map(({ v, display }) => {
    return {
      id: v.id,
      title: v.title ?? "",
      label: sizeLabel({
        title: v.title,
        denomination: metaValue(v.metadata, "denomination"),
        unit: typeof unit === "string" ? unit : null,
      }),
      popular: metaValue(v.metadata, "popular") === true,
      price: display.price,
      originalPrice: display.originalPrice,
      stock:
        v.manage_inventory && !v.allow_backorder
          ? v.inventory_quantity ?? 0
          : null,
      purchasable: isVariantPurchasable(v),
    }
  })
  // Original store rule (owner, 2026-11-06): the size staff flag (variant.metadata.popular) carries the bolt; when none is
  // flagged, the first size carries it, as on the original site. Wording for counsel: owner-decisions OL4.
  if (mapped.length > 1 && !mapped.some((v) => v.popular)) {
    mapped[0] = { ...mapped[0], popular: true }
  }
  // "Popular" means nothing with one size to choose from: a single-size product never carries the bolt on any surface
  // (card, rail, product page, sheet), even when staff flagged its only size.
  if (mapped.length < 2) return mapped.map((v) => (v.popular ? { ...v, popular: false } : v))
  return mapped
}

const formatNetWeight = (value: unknown, unit: unknown) => {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return null
  const u = typeof unit === "string" ? unit.trim() : ""
  return u ? `${n} ${u}` : `${n}`
}

export const toCatalogItem = (
  product: CatalogProduct,
  brandNames: Record<string, string>,
  currencyCode: string
): CatalogItem => {
  const profile = product.strain_profile ?? null
  const variants = sortVariantsBySize(product.variants ?? [])

  const catalogVariants = toCatalogVariants(product, variants)
  const prices = catalogVariants.map((v) => v.price)

  const brandSlugs = brandSlugsOf(profile?.brands)
  const brandSlug = brandSlugs[0] ?? null
  const brandName = (slug: string) => brandNames[slug] ?? prettifySlug(slug)
  const category = product.categories?.[0]
  const tier = profile?.tier && profile.tier !== "-" ? profile.tier : null
  const categoryTiers = ((category?.metadata ?? {}) as { tiers?: NameSlug[] })
    .tiers
  const tierLabel = tier
    ? categoryTiers?.find((t) => t.slug === tier)?.name ?? prettifySlug(tier)
    : null
  const format =
    profile?.subcategory && profile.subcategory !== "-"
      ? profile.subcategory
      : null
  const netWeight = formatNetWeight(
    metaValue(product.metadata, "net_weight"),
    metaValue(product.metadata, "net_weight_unit")
  )
  const packRaw = Number(metaValue(product.metadata, "pack_size"))
  const packSize = Number.isFinite(packRaw) && packRaw > 0 ? packRaw : null
  const productTypeRaw = metaValue(product.metadata, "product_type")
  const productType =
    typeof productTypeRaw === "string" && productTypeRaw.trim()
      ? prettifySlug(productTypeRaw)
      : null
  // Original card meta line: subcategory / net weight / pack size.
  const metaLine = [
    format ? prettifySlug(format) : null,
    netWeight,
    packSize ? `${packSize} pk` : null,
  ]
    .filter(Boolean)
    .join(" / ")

  return {
    id: product.id,
    handle: product.handle,
    title: product.title,
    thumbnail: product.thumbnail ?? product.images?.[0]?.url ?? null,
    photoCutout: productPhotoSize(product.thumbnail ?? product.images?.[0]?.url ?? "", product.metadata) !== null,
    listedAt: listedAt({
      createdAt: product.created_at ? String(product.created_at) : null,
      publishedAt: metaValue(product.metadata, "published_at"),
    }),
    brand: brandSlug ? brandName(brandSlug) : null,
    brandSlug,
    brands: brandSlugs.map((slug) => ({ slug, name: brandName(slug) })),
    productType,
    netWeight,
    packSize,
    metaLine,
    category: category
      ? { handle: category.handle, name: category.name }
      : null,
    strain: normalizeStrain(profile?.strain_type),
    tier,
    tierLabel,
    format,
    formatLabel: format ? prettifySlug(format) : null,
    feelings: catalogFeelings(profile?.effects),
    feelingsSource: profile?.effects_source === "ai_suggested" ? "ai_suggested" : "staff",
    lineage: profile?.lineage || null,
    potency: potencyLine(potencyOf(profile)),
    thc: knownPercent(profile?.thc_percentage),
    cbd: knownPercent(profile?.cbd_percentage),
    minPrice: prices.length ? Math.min(...prices) : null,
    maxPrice: prices.length ? Math.max(...prices) : null,
    currency: currencyCode,
    sizes: catalogVariants.map((v) => v.label).filter(Boolean),
    variants: catalogVariants,
    isNew: false,
    onSale: hasDeal(catalogVariants),
    // Sold out unless a size with a price can be bought: no sizes, or only unpriced sizes, is sold out (audit 8, finding 1).
    soldOut: !catalogVariants.some((v) => v.purchasable),
    featured: !!profile?.featured,
  }
}

/** "New" is a dated window (NEW_PRODUCT_WINDOW_DAYS, default 30) of in-stock products: the home rail, its
 * count and /store?view=new all read this flag, so they agree. */
const toItems = (products: CatalogProduct[], meta: CatalogMeta, currency: string, windowDays: number): CatalogItem[] => {
  const now = Date.now()
  return sortNewestFirst(products.map((p) => toCatalogItem(p, meta.brandNames, currency)))
    .map((item) => ({
      ...item,
      isNew: isNewProduct({ listedAt: item.listedAt, soldOut: item.soldOut, now, windowDays }),
    }))
}

const loadCatalog = async (countryCode: string, categoryId?: string): Promise<CatalogItem[]> => {
  const region = await getRegion(countryCode)
  if (!region) return []
  const [cards, meta] = await Promise.all([crawl(region.id, categoryId), getCatalogMeta()])
  return toItems(withCategoryTiers(cards, meta), meta, region.currency_code, await getNewWindowDays())
}

/**
 * Every product (optionally of one category) as `CatalogItem`s, newest first. SERVER ONLY and never sent whole to a
 * browser: listings take a page out of it (`lib/util/catalog-page.ts`). Memoized per request only, so home sections,
 * nav and footer share one crawl. It reads the tagged data cache directly, so a static page rebuilt after a catalog
 * change always sees fresh data.
 */
export const listCatalog = cache(
  async (countryCode: string, categoryId?: string): Promise<CatalogItem[]> => loadCatalog(countryCode, categoryId)
)

export const listCatalogForApi = (countryCode: string, categoryId?: string): Promise<CatalogItem[]> =>
  indexMemo.get(`${countryCode}:${categoryId ?? ""}`, () => loadCatalog(countryCode, categoryId))

/**
 * The newest `limit` products (optionally of one category) from ONE backend page, with the total count of the
 * category. For the page shell (bag upsells) and "you might also like", which never need the whole catalog.
 */
export const listCatalogSlice = cache(
  async (
    countryCode: string,
    opts: { categoryId?: string; limit?: number } = {}
  ): Promise<{ items: CatalogItem[]; count: number }> => {
    const region = await getRegion(countryCode)
    if (!region) return { items: [], count: 0 }
    const limit = Math.min(Math.max(1, opts.limit ?? 60), PAGE_SIZE)
    const [page, meta] = await Promise.all([
      fetchPage(region.id, 0, opts.categoryId, limit, true),
      getCatalogMeta(),
    ])
    return { items: toItems(page.products, meta, region.currency_code, await getNewWindowDays()), count: page.count }
  }
)

/** Category list with live product counts, in the order Medusa returns them. */
export const listCategoriesWithCounts = cache(
  async (countryCode: string): Promise<CatalogCategory[]> => {
    const [{ categories }, summary] = await Promise.all([
      getCatalogMeta(),
      getCatalogSummary(countryCode),
    ])
    const counts = new Map(summary.categories.map((c) => [c.handle, c.count]))
    return categories
      .filter((c) => !c.parentId)
      .map((c) => ({ ...c, count: counts.get(c.handle) ?? 0 }))
  }
)

/** Featured first, then a spread of highest-signal products as a fallback. */
export const pickFeatured = (items: CatalogItem[], limit = 8): CatalogItem[] => {
  const available = items.filter((i) => i.thumbnail && !i.soldOut)
  const featured = available.filter((i) => i.featured)
  if (featured.length >= limit) return featured.slice(0, limit)

  // Fallback while nothing is flagged featured: rotate through categories so
  // the rail is not 8 vapes, favoring items that have lab/lineage data.
  const score = (i: CatalogItem) =>
    (i.thc ? 2 : 0) +
    (i.lineage ? 1 : 0) +
    (i.strain ? 1 : 0) +
    (i.tier === "rare-jars" || i.tier === "rare" ? 2 : 0)

  const byCategory = new Map<string, CatalogItem[]>()
  available
    .filter((i) => !i.featured)
    .sort((a, b) => score(b) - score(a))
    .forEach((i) => {
      const key = i.category?.handle ?? "other"
      byCategory.set(key, [...(byCategory.get(key) ?? []), i])
    })

  const picks = [...featured]
  const buckets = Array.from(byCategory.values())
  for (let round = 0; picks.length < limit; round++) {
    let added = false
    for (const bucket of buckets) {
      if (bucket[round] && picks.length < limit) {
        picks.push(bucket[round])
        added = true
      }
    }
    if (!added) break
  }
  return picks
}

export type CatalogSummary = {
  categories: { handle: string; count: number; available: number }[]
  brands: { slug: string; count: number; available: number }[]
  feelings: { value: string; count: number; ai: boolean }[]
  rails: { key: string; count: number; ids: string[] }[]
}

/** Aggregate facts only, tagged exactly like the catalog. No full-product crawl for home or navigation counts. */
export const getCatalogSummary = cache(async (countryCode: string): Promise<CatalogSummary> => {
  const region = await getRegion(countryCode)
  if (!region) return { categories: [], brands: [], feelings: [], rails: [] }
  return sdk.client.fetch("/store/catalog-summary", {
    method: "GET",
    query: { region_id: region.id, window_days: await getNewWindowDays() },
    next: { revalidate: 60, tags: ["catalog:all", "catalog:list", "home", "search-snapshot", "sitemap"] },
    cache: "force-cache",
  })
})

/** Hydrate only the bounded union of home rail ids, with current calculated prices and the existing catalog tags. */
export const listHomeCatalog = cache(async (countryCode: string) => {
  const [summary, region, meta] = await Promise.all([getCatalogSummary(countryCode), getRegion(countryCode), getCatalogMeta()])
  if (!region) return { summary, items: [] as CatalogItem[] }
  const ids = Array.from(new Set(summary.rails.flatMap((r) => r.ids)))
  const products: CatalogProduct[] = []
  for (let at = 0; at < ids.length; at += PAGE_SIZE) {
    const page = await sdk.client.fetch<{ products: CatalogProduct[] }>("/store/products", {
      method: "GET",
      query: { id: ids.slice(at, at + PAGE_SIZE), limit: PAGE_SIZE, region_id: region.id, fields: LIST_FIELDS },
      next: { revalidate: 60, tags: ["catalog:all", "catalog:list", "home", "search-snapshot", "sitemap"] },
      cache: "force-cache",
    })
    products.push(...page.products)
  }
  return { summary, items: toItems(products, meta, region.currency_code, await getNewWindowDays()) }
})
