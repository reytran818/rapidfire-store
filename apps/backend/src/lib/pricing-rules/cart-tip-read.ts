import { listShippingOptionsForCartWorkflow } from "@medusajs/core-flows"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, QueryContext } from "@medusajs/framework/utils"
import { getWholeLineAvailability } from "../catalog-summary/availability"
import { DEALS_MODULE } from "../../modules/deals"
import type DealsModuleService from "../../modules/deals/service"
import { amountToCents } from "./money"
import { chooseTip, couldLowerShipping, tipLabel, tipReachCents, TIP_CATEGORY_ALLOW_LIST, type CartTip, type TipCandidate, type TipCart } from "./cart-tip"
import { tipSizeLabel } from "./cart-tip-label"
import { createPoolCache } from "./cart-tip-pool"
import { pricedForEveryone } from "./size-comparison-read"
import { expectedShippingCents, itemTotalFloorCents, loadTierPrices } from "./shipping-tier"

type Query = { graph(args: Record<string, unknown>): Promise<{ data: any[] }> }

const CART_FIELDS = [
  "id", "currency_code", "region_id", "shipping_address.country_code", "shipping_address.province", "shipping_address.city", "shipping_address.postal_code", "sales_channel_id", "completed_at", "item_total", "shipping_total", "total",
  "items.id", "items.variant_id", "items.quantity", "items.product_id", "items.is_tax_inclusive", "items.adjustments.id",
  "promotions.id", "credit_lines.id", "customer.id", "customer.groups.id",
  "shipping_methods.id", "shipping_methods.shipping_option_id", "shipping_methods.amount", "shipping_methods.adjustments.id",
]
export const PER_READ = 150
export const MAX_PAGES = 20

// The pool of allow-listed products, per sales channel and region (about 45 s). Stock and price of the CHOSEN item are re-read.
const pools = createPoolCache<TipCandidate[]>()
// Which shipping options a cart would be offered, kept as short as the pool: it changes only when staff change the delivery
// setup. Only the ids are kept; their prices are read fresh from the option every time.
const optionLists = createPoolCache<string[]>()
export const clearTipPools = () => { pools.clear(); automatic.clear(); optionLists.clear() }

/** The ids of the shipping options the cart would be offered now (region, sales channel, stock location, address), by Medusa's own rule: a read, nothing is written to the cart.
 * Without an address Medusa does not narrow by zone, so options of several zones count as several: no tip. One option that serves only PART of the country would
 * still be promised to everybody: a shop that adds such a zone must ask for the address first. */
export type OptionLister = (container: MedusaContainer, cartId: string) => Promise<string[]>
export const listCartShippingOptionIds: OptionLister = async (container, cartId) => {
  const { result } = await listShippingOptionsForCartWorkflow(container).run({ input: { cart_id: cartId } })
  return (result as Array<{ id: string }>).map((o) => o.id)
}

export type CartTipAnswer = {
  tip: CartTip | null
  /** How far below a tier a tip is possible right now: the highest allowed price in the pool, 0 for none, null when unknown. */
  reach_cents: number | null
}

// Whether any automatic promotion is active, kept a few seconds per process. Safe because (1) the tip is only shown while
// the cart on screen still carries the exact total the tip was priced for (tipIsCurrent), and a promotion that starts
// is applied to the cart by Medusa's next refresh, which changes the cart's total or puts adjustments on its lines, so
// such a tip stops showing or is not offered; (2) the Deals & fees completion guard prices the real order again, so
// the promise is never charged. In the worst case a promotion that began within these seconds leaves a tip's "your
// total goes up" figure out by the promotion's effect until the cart is read again. A failed read is never kept.
export const AUTOMATIC_PROMOTION_TTL_MS = 5_000
const automatic = createPoolCache<boolean>(AUTOMATIC_PROMOTION_TTL_MS)

const none = (reach: number | null): CartTipAnswer => ({ tip: null, reach_cents: reach })

/**
 * The tip for a cart (or null) and the reach of tips. Any failed read means no tip: one that cannot be proven is not shown.
 * Reads are ordered by cost and the function leaves as early as it can: settings, the cart, the pool (cached for all
 * shoppers), the shipping tiers; then it stops when even an item at the highest allowed price cannot lower shipping.
 */
export async function readCartTip(container: MedusaContainer, cartId: string, listOptions: OptionLister = listCartShippingOptionIds): Promise<CartTipAnswer> {
  try {
    const settings = await container.resolve<DealsModuleService>(DEALS_MODULE).getCartTip()
    if (!settings.enabled) return none(0)
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
    const { data: carts } = await query.graph({ entity: "cart", fields: CART_FIELDS, filters: { id: cartId } })
    const cart = carts[0]
    if (!cart || cart.completed_at || !cart.region_id || !cart.sales_channel_id || !cart.items?.length) return none(null)

    const poolInput = { regionId: cart.region_id, currency: String(cart.currency_code), channelId: cart.sales_channel_id }
    const pool = await pools.get(`${cart.sales_channel_id}:${cart.region_id}`, () => readPool(query, poolInput))
    const reach = tipReachCents(pool, settings)

    const methods = cart.shipping_methods ?? []
    if (methods.length > 1 || methods[0]?.adjustments?.length || (methods.length === 1 && !methods[0].shipping_option_id)) return none(reach)
    if (cart.items.some((i: any) => i.adjustments?.length || !i.variant_id || !i.product_id)) return none(reach)
    if (cart.customer?.groups?.length) return none(reach)
    if (reach <= 0 || (methods.length === 1 && amountToCents(methods[0].amount) <= 0)) return none(reach)

    // No method yet (the checkout was never opened): price the cart from the ONE option it would get. With none or several
    // there is no tip. Nothing is written to the cart. The cart on screen holds no shipping, so its total must be its items.
    const projected = methods.length === 0
    let optionId: string = methods[0]?.shipping_option_id
    if (projected) {
      if (amountToCents(cart.total) !== amountToCents(cart.item_total)) return none(reach)
      const address = cart.shipping_address ?? {}
      const key = [cart.sales_channel_id, cart.region_id, address.country_code, address.province, address.city, address.postal_code].map((v) => v ?? "").join("|")
      const ids = [...new Set(await optionLists.get(key, () => listOptions(container, cart.id)))]
      if (ids.length !== 1) return none(reach)
      optionId = ids[0]
    }

    const { prices, ok } = await loadTierPrices(container, [optionId])
    if (!ok) return none(reach)
    const tierPrices = prices.get(optionId) ?? []
    const itemTotalCents = amountToCents(cart.item_total)
    const shippingCents = projected
      ? expectedShippingCents(tierPrices, String(cart.currency_code).toLowerCase(), itemTotalFloorCents(itemTotalCents / 100))
      : amountToCents(methods[0].amount)
    if (shippingCents === null || shippingCents <= 0) return none(reach)
    const base = { currency_code: String(cart.currency_code).toLowerCase(), item_total_cents: itemTotalCents, shipping_cents: shippingCents }
    // Even the dearest allowed item cannot lower shipping: stop before the promotion, product and variant reads.
    if (!couldLowerShipping(base, tierPrices, reach)) return none(reach)

    const hasAutomatic = await automatic.get("any", async () =>
      (await query.graph({ entity: "promotion", fields: ["id"], filters: { is_automatic: true, status: "active" } })).data.length > 0)

    const lines: Record<string, number> = {}
    for (const i of cart.items) lines[i.variant_id] = (lines[i.variant_id] ?? 0) + Number(i.quantity)
    const productIds: string[] = [...new Set<string>(cart.items.map((i: any) => i.product_id))]
    const { data: lineProducts } = await query.graph({ entity: "product", fields: ["id", "categories.id"], filters: { id: productIds } })
    const categoriesOf = new Map<string, string[]>(lineProducts.map((p: any) => [p.id, (p.categories ?? []).map((c: any) => c.id)]))
    const lineCategoryIds = cart.items.flatMap((i: any) => categoriesOf.get(i.product_id) ?? [])
    const { data: lineVariants } = await query.graph({
      entity: "product_variant", fields: ["id", "inventory_items.inventory_item_id"], filters: { id: Object.keys(lines) },
    })
    const lineInventory = lineVariants.flatMap((v: any) => (v.inventory_items ?? []).map((l: any) => l.inventory_item_id)).filter(Boolean)
    const state: TipCart = {
      ...base,
      line_inventory_item_ids: lineInventory,
      customer_group_count: 0,
      total_cents: projected ? itemTotalCents + shippingCents : amountToCents(cart.total),
      cart_total_cents: amountToCents(cart.total),
      lines,
      line_category_ids: lineCategoryIds,
      shipping_option_count: 1,
      has_promotion: (cart.promotions?.length ?? 0) > 0,
      has_credit_line: (cart.credit_lines?.length ?? 0) > 0,
      has_automatic_promotion: hasAutomatic,
      completed: false,
      tax_inclusive: cart.items.every((i: any) => i.is_tax_inclusive === true) ? true : null,
    }
    const chosen = chooseTip(state, tierPrices, pool, settings)
    if (!chosen) return none(reach)
    // The pool may be 45 s old: judge the chosen item again with its stock and price read now.
    const fresh = await readPool(query, { ...poolInput, variantId: chosen.variant_id })
    return { tip: chooseTip(state, tierPrices, fresh, settings), reach_cents: reach }
  } catch {
    return none(null)
  }
}

export async function readPool(query: Query, input: { regionId: string; currency: string; channelId: string; variantId?: string }): Promise<TipCandidate[]> {
  const context = { variants: { calculated_price: QueryContext({ region_id: input.regionId, currency_code: input.currency }) } }
  const fields = [
    "id", "handle", "title", "subtitle", "thumbnail", "metadata", "sales_channels.id", "categories.id", "categories.handle",
    "variants.id", "variants.title", "variants.metadata", "variants.manage_inventory", "variants.allow_backorder",
    "variants.calculated_price.calculated_amount", "variants.calculated_price.currency_code",
    "variants.calculated_price.is_calculated_price_tax_inclusive",
  ]
  // Only allow-listed categories are read, and the query pages through all of them: no window of the first products by id.
  const products: any[] = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data } = await query.graph({
      entity: "product", fields, context,
      filters: { status: "published", categories: { handle: [...TIP_CATEGORY_ALLOW_LIST] }, ...(input.variantId ? { variants: { id: input.variantId } } : {}) },
      pagination: { take: PER_READ, skip: page * PER_READ, order: { id: "ASC" } },
    })
    products.push(...data)
    if (data.length < PER_READ) break
  }
  const inChannel = products.filter((p) => (p.sales_channels ?? []).some((c: any) => c.id === input.channelId))
  const variants = inChannel.flatMap((p: any) => (p.variants ?? []).filter((v: any) => (!input.variantId || v.id === input.variantId) && v.manage_inventory && !v.allow_backorder))
  if (!variants.length) return []
  const ids = variants.map((v: any) => v.id)
  const [stock, { data: rows }] = await Promise.all([
    getWholeLineAvailability(query as never, { variant_ids: ids, sales_channel_id: input.channelId }),
    query.graph({
      entity: "product_variant",
      fields: [
        "id", "inventory_items.inventory_item_id",
        "price_set.prices.min_quantity", "price_set.prices.max_quantity", "price_set.prices.price_rules.attribute",
        "price_set.prices.price_list.status", "price_set.prices.price_list.price_list_rules.attribute",
      ],
      filters: { id: ids },
    }),
  ])
  const extra = new Map<string, any>(rows.map((r: any) => [r.id, r]))
  return inChannel.flatMap((p: any) => (p.variants ?? []).flatMap((v: any): TipCandidate[] => {
    if (input.variantId && v.id !== input.variantId) return []
    const price = v.calculated_price
    const row = extra.get(v.id)
    if (!row || !price || typeof price.calculated_amount !== "number") return []
    return [{
      variant_id: v.id, product_id: p.id, handle: p.handle, title: p.title, size_label: tipLabel(p.subtitle, tipSizeLabel({ title: v.title, denomination: v.metadata?.denomination, unit: p.metadata?.unit })), thumbnail: p.thumbnail ?? null,
      category_ids: (p.categories ?? []).map((c: any) => c.id), category_handles: (p.categories ?? []).map((c: any) => c.handle),
      unit: p.metadata?.unit, price_cents: amountToCents(price.calculated_amount), currency_code: String(price.currency_code ?? "").toLowerCase(),
      tax_inclusive: price.is_calculated_price_tax_inclusive === true, stock: stock[v.id]?.availability ?? null,
      manage_inventory: v.manage_inventory === true, allow_backorder: v.allow_backorder === true,
      inventory_item_ids: (row.inventory_items ?? []).map((l: any) => l.inventory_item_id).filter(Boolean),
      priced_for_everyone: pricedForEveryone(row),
    }]
  }))
}
