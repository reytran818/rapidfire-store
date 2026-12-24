import { ContainerRegistrationKeys, QueryContext } from "@medusajs/framework/utils"
import { getWholeLineAvailability } from "../catalog-summary/availability"
import type { LiveVariantState } from "./cards"
import { isVariantInStock } from "./snapshot"
import type { QueryLike } from "./sources"
import type { Snapshot } from "./types"
import { compareStrings, toNumber } from "./normalize"

type Scope = { resolve<T = unknown>(key: string): T }

type LiveScope = { sales_channel_ids?: string[]; variant_sales_channels?: Record<string, string[]> }
export type LiveCatalog = Snapshot & LiveScope

function channelsFor(snapshot: Pick<Snapshot, "sales_channel_id"> & LiveScope): string[] {
  return snapshot.sales_channel_ids ?? (snapshot.sales_channel_id ? [snapshot.sales_channel_id] : [])
}

type ProductStatusRow = { id: string; status?: string | null; sales_channels?: { id: string }[] | null }

/** True when the product is published and sold in the channel. */
export function isSellableRow(row: ProductStatusRow, salesChannelId: string | null): boolean {
  if (row.status !== "published") return false
  if (!salesChannelId) return true
  return (row.sales_channels ?? []).some((c) => c.id === salesChannelId)
}

/**
 * The ids (out of `productIds`) that are still published and in the snapshot's sales channel, looked up
 * on every request. Deleted products and failed lookups are never treated as sellable.
 */
export async function loadSellableProductIds(
  scope: Scope,
  snapshot: Pick<Snapshot, "sales_channel_id">,
  productIds: string[]
): Promise<Set<string>> {
  const sellable = new Set<string>()
  const missing = [...new Set(productIds)]
  if (missing.length === 0) return sellable

  try {
    const query = scope.resolve<QueryLike>(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "product",
      fields: ["id", "status", "sales_channels.id"],
      filters: { id: missing },
    })
    for (const row of data as ProductStatusRow[]) {
      const ok = isSellableRow(row, snapshot.sales_channel_id)
      if (ok) sellable.add(row.id)
    }
  } catch {
    // No snapshot fallback for unverified products.
  }
  return sellable
}

/**
 * Current price and stock for a few variants (the ones about to be returned
 * on a card or used by reorder). Uncached in every process. Missing rows, prices,
 * channels and failed lookups leave variants unavailable, with no snapshot fallback.
 */
export async function loadLiveVariants(
  scope: Scope,
  snapshot: Pick<Snapshot, "region_id" | "currency_code" | "sales_channel_id"> & LiveScope,
  variantIds: string[]
): Promise<Map<string, LiveVariantState>> {
  const result = new Map<string, LiveVariantState>()
  const missing = [...new Set(variantIds)]
  for (const id of missing) result.set(id, { price: null, in_stock: false, available: 0 })
  const channels = channelsFor(snapshot)
  if (missing.length === 0 || !channels.length) return result

  try {
    const query = scope.resolve<QueryLike>(ContainerRegistrationKeys.QUERY)
    const [availability, rows] = await Promise.all([
      Promise.all(channels.map(async channel => ({
        channel,
        variants: await getWholeLineAvailability(query, {
          variant_ids: missing.filter(id => !snapshot.variant_sales_channels || snapshot.variant_sales_channels[id]?.includes(channel)),
          sales_channel_id: channel,
        }),
      }))),
      query.graph({
        entity: "product_variant",
        fields: ["id", "manage_inventory", "allow_backorder", "calculated_price.calculated_amount"],
        filters: { id: missing },
        ...(snapshot.region_id
          ? {
              context: {
                calculated_price: QueryContext({
                  region_id: snapshot.region_id,
                  currency_code: snapshot.currency_code,
                }),
              },
            }
          : {}),
      }),
    ])
    for (const row of rows.data as {
      id: string
      manage_inventory?: boolean | null
      allow_backorder?: boolean | null
      calculated_price?: { calculated_amount?: number | null } | null
    }[]) {
      const amount = row.calculated_price?.calculated_amount
      const units = availability.reduce((best, channel) => {
        const quantity = channel.variants[row.id]?.availability
        return typeof quantity === "number" && Number.isFinite(quantity) ? Math.max(best, quantity) : best
      }, 0)
      const priced = typeof amount === "number" && Number.isFinite(amount) && amount >= 0
      const state: LiveVariantState = {
        price: priced ? amount : null,
        in_stock: isVariantInStock(row, units) && priced,
        purchasable: (isVariantInStock(row, units) || row.allow_backorder === true) && priced,
        available: !row.manage_inventory || row.allow_backorder ? null : Math.max(0, units ?? 0),
      }
      result.set(row.id, state)
    }
  } catch {
    // Keep unavailable states. A failed lookup cannot revive an old price or stock value.
  }
  return result
}

/**
 * Refresh candidate membership before resolving sizes or reading price/stock.
 * The snapshot owns ranking, never the current list of variants. Failed or
 * missing product reads remove candidates rather than restoring snapshot sizes.
 * This request-local copy never mutates the shared recommendation snapshot.
 */
export async function loadCurrentCatalog(
  scope: Scope,
  snapshot: Snapshot,
  productIds: string[],
  salesChannelIds?: string[]
): Promise<LiveCatalog> {
  const channels = salesChannelIds ?? channelsFor(snapshot)
  const variantChannels: Record<string, string[]> = {}
  const ids = [...new Set(productIds)].filter((id) => !!snapshot.products[id])
  if (!ids.length) return { ...snapshot, sales_channel_ids: channels, variant_sales_channels: variantChannels }
  const products = { ...snapshot.products }
  for (const id of ids) delete products[id]
  try {
    if (!channels.length) return { ...snapshot, products, sales_channel_ids: channels, variant_sales_channels: variantChannels }
    const query = scope.resolve<QueryLike>(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "product",
      fields: ["id", "handle", "title", "status", "sales_channels.id", "variants.id", "variants.title", "variants.metadata"],
      filters: { id: ids },
    })
    for (const row of data as (ProductStatusRow & {
      handle?: string | null
      title?: string | null
      variants?: { id: string; title?: string | null; metadata?: Record<string, unknown> | null }[] | null
    })[]) {
      const linkedChannels = channels.filter(channel => isSellableRow(row, channel))
      if (!ids.includes(row.id) || !linkedChannels.length) continue
      if (typeof row.handle !== "string" || !row.handle.trim() || typeof row.title !== "string" || !row.title.trim()) continue
      for (const variant of row.variants ?? []) variantChannels[variant.id] = linkedChannels
      products[row.id] = {
        ...snapshot.products[row.id],
        handle: row.handle,
        title: row.title,
        from_price: null,
        in_stock: false,
        variants: (row.variants ?? []).map((v) => ({
          id: v.id,
          title: v.title ?? "",
          denomination: toNumber(v.metadata?.denomination),
          price: null,
          in_stock: false,
        })).sort((a, b) =>
          (a.denomination ?? Number.MAX_SAFE_INTEGER) - (b.denomination ?? Number.MAX_SAFE_INTEGER) ||
          compareStrings(a.title, b.title)
        ),
      }
    }
  } catch {
    // Current membership could not be verified. Keep candidates absent.
  }
  return { ...snapshot, products, sales_channel_ids: channels, variant_sales_channels: variantChannels }
}
