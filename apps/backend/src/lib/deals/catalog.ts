import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, QueryContext } from "@medusajs/framework/utils"
import { amountToCents } from "../pricing-rules/money"
import { readAllPages } from "../catalog-health/paging"
import type { CatalogProduct, CatalogVariant } from "./eligibility"

type Query = { graph(args: Record<string, unknown>, options?: Record<string, unknown>): Promise<{ data: unknown[] }> }

export type StoreContext = { sales_channel_id: string | null; region_id: string | null; currency_code: string }

const PRODUCT_FIELDS = [
  "id",
  "handle",
  "title",
  "thumbnail",
  "status",
  "categories.handle",
  "strain_profile.brands",
  "variants.id",
  "variants.title",
  "variants.metadata",
  "variants.manage_inventory",
  "variants.allow_backorder",
  "variants.calculated_price.calculated_amount",
  "variants.calculated_price.original_amount",
]

/** Internal callers may use the default channel. Store routes must first require a linked key channel. */
export async function loadStoreContext(
  container: Pick<MedusaContainer, "resolve">,
  hint: { salesChannelId?: string | null; regionId?: string | null } = {}
): Promise<StoreContext> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
  const { data: stores } = (await query.graph({
    entity: "store",
    fields: ["default_sales_channel_id", "supported_currencies.currency_code", "supported_currencies.is_default"],
  })) as { data: Array<{ default_sales_channel_id?: string | null; supported_currencies?: Array<{ currency_code: string; is_default?: boolean }> }> }
  const store = stores[0]
  const currencies = store?.supported_currencies ?? []
  const currency = (currencies.find((c) => c.is_default) ?? currencies[0])?.currency_code ?? "usd"
  const { data: regions } = (await query.graph({ entity: "region", fields: ["id", "currency_code"] })) as {
    data: Array<{ id: string; currency_code: string }>
  }
  const region = regions.find((r) => r.id === hint.regionId) ?? regions.find((r) => r.currency_code === currency) ?? regions[0] ?? null
  return {
    sales_channel_id: hint.salesChannelId ?? store?.default_sales_channel_id ?? null,
    region_id: region?.id ?? null,
    currency_code: region?.currency_code ?? currency,
  }
}

type RawProduct = {
  id: string
  handle: string
  title: string
  thumbnail?: string | null
  status?: string
  categories?: Array<{ handle: string }>
  strain_profile?: { brands?: string[] | null } | null
  variants?: Array<{
    id: string
    title?: string | null
    metadata?: Record<string, unknown> | null
    manage_inventory?: boolean
    allow_backorder?: boolean
    calculated_price?: { calculated_amount?: unknown; original_amount?: unknown } | null
  }>
}

type InventoryLink = {
  variant_id: string
  required_quantity: number
  inventory?: { location_levels?: Array<{ location_id: string; available_quantity: number }> } | null
}

/** Each kit component must fit the whole line at one location, as Medusa reserves it. */
export async function variantAvailability(query: Query, variantIds: string[], salesChannelId: string): Promise<Record<string, number | null>> {
  const { data: locations } = await query.graph({
    entity: "sales_channel_locations",
    fields: ["stock_location_id"],
    filters: { sales_channel_id: salesChannelId },
  }, { cache: { tags: ["LinkSalesChannelStockLocation:list:*"] } })
  const locationIds = new Set((locations as { stock_location_id: string }[]).map((row) => row.stock_location_id))
  const availability: Record<string, number | null> = {}
  for (let i = 0; i < variantIds.length; i += 500) {
    const chunk = variantIds.slice(i, i + 500)
    const { data } = await query.graph({
      entity: "product_variant_inventory_items",
      fields: ["variant_id", "required_quantity", "inventory.*", "inventory.location_levels.*"],
      filters: { variant_id: chunk },
    }, { cache: {
      tags: [...chunk.map((id) => `ProductVariant:${id}`), "LinkProductVariantInventoryItem:list:*", "ReservationItem:list:*"],
      computeAutomaticTags: true,
    } })
    for (const id of chunk) availability[id] = null
    for (const link of data as InventoryLink[]) {
      const required = Number(link.required_quantity)
      let capacity = 0
      if (Number.isFinite(required) && required > 0) {
        for (const level of link.inventory?.location_levels ?? []) {
          const quantity = Number(level.available_quantity)
          if (locationIds.has(level.location_id) && Number.isFinite(quantity)) {
            capacity = Math.max(capacity, Math.floor(quantity / required))
          }
        }
      }
      const previous = availability[link.variant_id]
      availability[link.variant_id] = previous === null || previous === undefined ? capacity : Math.min(previous, capacity)
    }
  }
  return availability
}

/** Published products in the given categories with sale-aware prices and stock, as plain rows. */
export async function loadCatalogForCategories(
  container: Pick<MedusaContainer, "resolve">,
  categoryHandles: string[],
  ctx: StoreContext
): Promise<CatalogProduct[]> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
  const { data: categories } = (await query.graph({
    entity: "product_category",
    fields: ["id", "handle"],
    filters: { handle: categoryHandles },
  })) as { data: Array<{ id: string }> }
  if (!categories.length || !ctx.region_id || !ctx.sales_channel_id) {
    return []
  }
  const links = await readAllPages(async (skip, take) => {
    const { data } = await query.graph({
      entity: "product_sales_channel",
      fields: ["product_id"],
      filters: { sales_channel_id: [ctx.sales_channel_id] },
      pagination: { skip, take, order: { product_id: "ASC" } },
    })
    return data as { product_id: string }[]
  }, 500)
  const ids = Array.from(new Set(links.map((link) => link.product_id)))
  const data: RawProduct[] = []
  for (let at = 0; at < ids.length; at += 500) {
    const { data: products } = await query.graph({
      entity: "product",
      fields: PRODUCT_FIELDS,
      filters: { status: "published", id: ids.slice(at, at + 500), categories: { id: categories.map((c) => c.id) } },
      pagination: { take: 500, order: { id: "ASC" } },
      context: {
        variants: { calculated_price: QueryContext({ region_id: ctx.region_id, currency_code: ctx.currency_code }) },
      },
    })
    data.push(...products as RawProduct[])
  }

  const variantIds = data.flatMap((p) => (p.variants ?? []).map((v) => v.id))
  const availability = await variantAvailability(query, variantIds, ctx.sales_channel_id)

  return data.map((p) => ({
    id: p.id,
    handle: p.handle,
    title: p.title,
    thumbnail: p.thumbnail ?? null,
    brands: Array.isArray(p.strain_profile?.brands) ? (p.strain_profile?.brands as string[]) : [],
    category_handles: (p.categories ?? []).map((c) => c.handle),
    variants: (p.variants ?? []).map((v): CatalogVariant => {
      const d = Number(v.metadata?.denomination)
      const price = v.calculated_price?.calculated_amount
      const original = v.calculated_price?.original_amount
      const priceCents = price === undefined || price === null ? null : amountToCents(price)
      const originalCents = original === undefined || original === null ? null : amountToCents(original)
      return {
        id: v.id,
        title: v.title ?? null,
        denomination: Number.isFinite(d) ? d : null,
        price_cents: priceCents,
        original_cents: originalCents !== null && priceCents !== null && originalCents > priceCents ? originalCents : null,
        available: availability[v.id] ?? null,
        manage_inventory: v.manage_inventory,
        allow_backorder: v.allow_backorder,
      }
    }),
  }))
}
