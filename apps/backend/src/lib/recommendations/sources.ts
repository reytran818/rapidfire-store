import { ContainerRegistrationKeys, QueryContext } from "@medusajs/framework/utils"
import { getWholeLineAvailability } from "../catalog-summary/availability"
import { loadPaidCheckTotals } from "../../modules/cashapp-payment/lib/fulfillment-guard"
import { isTesterOrder, loadTesterFilter } from "../staff/notes"
import type { Scope } from "../staff/service"
import { MAX_CUSTOMER_ORDERS, MAX_ORDERS_PER_BUILD, ORDER_WINDOW_DAYS } from "./config"
import { buildSnapshot, CatalogRow } from "./snapshot"
import type { RawOrder, Snapshot } from "./types"

/** The slice of the Medusa query API used here (also what tests fake). */
export type QueryLike = {
  graph(
    args: Record<string, unknown>,
    options?: Record<string, unknown>
  ): Promise<{ data: unknown[] }>
}

export type StoreContext = {
  sales_channel_id: string | null
  region_id: string | null
  currency_code: string
}

const PAGE = 500

export const ORDER_FIELDS = [
  "id",
  "display_id",
  "custom_display_id",
  "status",
  "created_at",
  "customer_id",
  "currency_code",
  "region_id",
  "metadata",
  "payment_collections.status",
  "payment_collections.payments.provider_id",
  "payment_collections.payments.amount",
  "payment_collections.payments.raw_amount",
  "payment_collections.payments.captured_at",
  "payment_collections.payments.canceled_at",
  "items.product_id",
  "items.variant_id",
  // Medusa's order query leaves items.quantity null unless it is paginated;
  // items.detail.quantity is always filled, so both are read.
  "items.quantity",
  "items.detail.quantity",
  "items.title",
  "items.unit_price",
  "items.metadata",
]

const PRODUCT_FIELDS = [
  "id",
  "handle",
  "title",
  "thumbnail",
  "metadata",
  "categories.id",
  "categories.name",
  "categories.handle",
  "sales_channels.id",
  "strain_profile.strain_type",
  "strain_profile.tier",
  "strain_profile.brands",
  "strain_profile.featured",
  "strain_profile.rating",
  "variants.id",
  "variants.title",
  "variants.metadata",
  "variants.manage_inventory",
  "variants.allow_backorder",
  "variants.calculated_price.calculated_amount",
]

export async function loadStoreContext(query: QueryLike): Promise<StoreContext> {
  const { data: stores } = (await query.graph({
    entity: "store",
    fields: ["id", "default_sales_channel_id", "supported_currencies.currency_code", "supported_currencies.is_default"],
  })) as { data: { default_sales_channel_id?: string | null; supported_currencies?: { currency_code: string; is_default?: boolean }[] }[] }
  const store = stores[0]
  const currencies = store?.supported_currencies ?? []
  const currency = (currencies.find((c) => c.is_default) ?? currencies[0])?.currency_code ?? "usd"

  const { data: regions } = (await query.graph({
    entity: "region",
    fields: ["id", "currency_code"],
  })) as { data: { id: string; currency_code: string }[] }
  const region = regions.find((r) => r.currency_code === currency) ?? regions[0] ?? null

  return {
    sales_channel_id: store?.default_sales_channel_id ?? null,
    region_id: region?.id ?? null,
    currency_code: region?.currency_code ?? currency,
  }
}

async function paginate<T>(
  query: QueryLike,
  args: Record<string, unknown>,
  max = Number.MAX_SAFE_INTEGER
): Promise<T[]> {
  const rows: T[] = []
  for (let skip = 0; rows.length < max; skip += PAGE) {
    const take = Math.min(PAGE, max - rows.length)
    const { data } = await query.graph({ ...args, pagination: { ...(args.pagination as object), skip, take } })
    rows.push(...(data as T[]))
    if (data.length < take) break
  }
  return rows
}

export async function loadCatalogRows(query: QueryLike, ctx: StoreContext): Promise<CatalogRow[]> {
  return paginate<CatalogRow>(query, {
    entity: "product",
    fields: PRODUCT_FIELDS,
    filters: { status: "published" },
    pagination: { order: { id: "ASC" } },
    ...(ctx.region_id
      ? {
          context: {
            variants: {
              calculated_price: QueryContext({
                region_id: ctx.region_id,
                currency_code: ctx.currency_code,
              }),
            },
          },
        }
      : {}),
  })
}

export async function loadAvailability(
  query: QueryLike,
  variantIds: string[],
  salesChannelId: string | null
): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {}
  if (!salesChannelId) return out
  for (let i = 0; i < variantIds.length; i += PAGE) {
    const chunk = variantIds.slice(i, i + PAGE)
    const result = await getWholeLineAvailability(query, {
      variant_ids: chunk,
      sales_channel_id: salesChannelId,
    })
    for (const id of chunk) out[id] = result[id]?.availability ?? null
  }
  return out
}

/** Brand slug to display name, from the `brands` list in category metadata. */
export async function loadBrandNames(query: QueryLike): Promise<Record<string, string>> {
  const { data } = (await query.graph({
    entity: "product_category",
    fields: ["id", "metadata"],
  })) as { data: { metadata?: { brands?: { slug?: string; name?: string }[] } | null }[] }
  const names: Record<string, string> = {}
  for (const category of data) {
    const brands = category.metadata?.brands
    if (!Array.isArray(brands)) continue
    for (const b of brands) {
      if (b?.slug && b?.name) names[b.slug] = b.name
    }
  }
  return names
}

export async function loadOrdersForBuild(query: QueryLike, now: number): Promise<RawOrder[]> {
  const cutoff = new Date(now - ORDER_WINDOW_DAYS * 86_400_000)
  return paginate<RawOrder>(
    query,
    {
      entity: "order",
      fields: ORDER_FIELDS,
      filters: { created_at: { $gte: cutoff } },
      pagination: { order: { created_at: "DESC" } },
    },
    MAX_ORDERS_PER_BUILD
  )
}

/** One customer's orders, newest first. The caller only passes the signed-in customer's own id. */
export async function loadCustomerOrders(
  query: QueryLike,
  customerId: string,
  take = MAX_CUSTOMER_ORDERS
): Promise<RawOrder[]> {
  const { data } = await query.graph({
    entity: "order",
    fields: ORDER_FIELDS,
    filters: { customer_id: customerId },
    pagination: { take, order: { created_at: "DESC" } },
  })
  return data as RawOrder[]
}

/** Overlay the shared original totals in one query. Missing totals never prove a free purchase. */
export async function withPaidCheckTotals(scope: Scope, orders: RawOrder[]): Promise<RawOrder[]> {
  const totals = await loadPaidCheckTotals(scope as never, orders.map(order => order.id))
  return orders.map(order => ({ ...order, total: totals.get(order.id) ?? null }))
}

/** Reads the catalog, stock and paid orders and builds a fresh snapshot. */
export async function buildSnapshotFromStore(scope: Scope, now = Date.now()): Promise<Snapshot> {
  const query = scope.resolve<QueryLike>(ContainerRegistrationKeys.QUERY)
  const ctx = await loadStoreContext(query)
  const [products, brandNames, orders, testerFilter] = await Promise.all([
    loadCatalogRows(query, ctx),
    loadBrandNames(query),
    loadOrdersForBuild(query, now),
    loadTesterFilter(scope),
  ])
  const variantIds = products.flatMap((p) => (p.variants ?? []).map((v) => v.id))
  const availability = await loadAvailability(query, variantIds, ctx.sales_channel_id)
  return buildSnapshot({
    now,
    products,
    orders: await withPaidCheckTotals(scope, orders.filter((order) => !isTesterOrder(order, testerFilter))),
    availability,
    brandNames,
    currency_code: ctx.currency_code,
    region_id: ctx.region_id,
    sales_channel_id: ctx.sales_channel_id,
  })
}
