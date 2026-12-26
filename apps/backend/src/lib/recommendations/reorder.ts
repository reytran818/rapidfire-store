import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { addToCartWorkflow, createCartWorkflow } from "@medusajs/medusa/core-flows"
import { cartIsLocked, CART_LOCKED_MESSAGE } from "../../modules/crypto-payment/lib/cart-lock"
import { paidAtMainStore } from "../octopay/hand-over"
import type { LiveVariantState } from "./cards"
import { loadCurrentCatalog, loadLiveVariants } from "./live"
import { isCancelledBeforePayment, resolveLine, resolveOrderLines } from "./orders"
import { getSnapshot } from "./snapshot-store"
import type { QueryLike } from "./sources"
import { ORDER_FIELDS } from "./sources"
import type { RawOrder, Snapshot } from "./types"

type Scope = { resolve<T = unknown>(key: string): T }

/** Error code on refusals written for shoppers; the storefront shows a 400's text only with this code. */
export const REORDER_REFUSED_CODE = "reorder_refused"

export type ReorderSkipReason = "no_longer_sold" | "size_unavailable" | "out_of_stock" | "could_not_add"

export type ReorderLine = {
  product_id: string
  variant_id: string
  title: string
  variant_title: string
  quantity: number
}

export type ReorderPlan = {
  add: ReorderLine[]
  /** Added with a smaller quantity than the order had, because that is all that is in stock. */
  adjusted: (ReorderLine & { requested: number })[]
  skipped: { product_id: string | null; title: string; variant_title: string; quantity: number; reason: ReorderSkipReason }[]
}

/**
 * Decides, line by line, what a past order can still put in a cart. Lines
 * for the same size are merged. A line is skipped when the product is no
 * longer published, its size is gone or it is out of stock; when only some
 * units remain the line is added with that quantity (reported in `adjusted`).
 * Legacy imported lines are matched through the catalog's legacy id map.
 */
export function planReorder(
  order: RawOrder,
  snapshot: Snapshot,
  live: ReadonlyMap<string, LiveVariantState> | null
): ReorderPlan {
  const plan: ReorderPlan = { add: [], adjusted: [], skipped: [] }
  const merged = new Map<string, ReorderLine & { requested: number }>()

  for (const item of order.items ?? []) {
    const line = resolveLine(item, snapshot)
    if (!line) {
      // Fee lines have no product; an imported product line the catalog cannot
      // match (its legacy product is gone) is reported instead of dropped.
      if (item.metadata?.legacy_product_id) {
        plan.skipped.push({
          product_id: null,
          title: item.title ?? "",
          variant_title: "",
          quantity: Math.max(1, Math.floor(Number(item.quantity ?? item.detail?.quantity) || 1)),
          reason: "no_longer_sold",
        })
      }
      continue
    }
    const product = snapshot.products[line.product_id]
    if (!product) {
      plan.skipped.push({
        product_id: line.product_id,
        title: line.title,
        variant_title: "",
        quantity: line.quantity,
        reason: "no_longer_sold",
      })
      continue
    }
    const variant = line.variant_id ? product.variants.find((v) => v.id === line.variant_id) : undefined
    if (!variant) {
      plan.skipped.push({
        product_id: product.id,
        title: product.title,
        variant_title: "",
        quantity: line.quantity,
        reason: "size_unavailable",
      })
      continue
    }
    const key = variant.id
    const existing = merged.get(key)
    if (existing) {
      existing.quantity += line.quantity
      existing.requested += line.quantity
    } else {
      merged.set(key, {
        product_id: product.id,
        variant_id: variant.id,
        title: product.title,
        variant_title: variant.title,
        quantity: line.quantity,
        requested: line.quantity,
      })
    }
  }

  for (const line of merged.values()) {
    const product = snapshot.products[line.product_id]
    const snapVariant = product.variants.find((v) => v.id === line.variant_id)!
    const state = live?.get(line.variant_id)
    const purchasable = live ? !!(state?.purchasable ?? state?.in_stock) && state?.price !== null : snapVariant.in_stock
    const available = state ? state.available ?? null : null
    if (!purchasable || available === 0) {
      plan.skipped.push({
        product_id: line.product_id,
        title: line.title,
        variant_title: line.variant_title,
        quantity: line.requested,
        reason: "out_of_stock",
      })
      continue
    }
    const { requested, ...rest } = line
    if (available !== null && available < requested) {
      plan.adjusted.push({ ...rest, quantity: available, requested })
      plan.add.push({ ...rest, quantity: available })
    } else {
      plan.add.push(rest)
    }
  }
  return plan
}

export type AddToCart = (lines: { variant_id: string; quantity: number }[]) => Promise<void>

/**
 * Adds the planned lines through `addToCart` (Medusa's addToCartWorkflow). One
 * call for all lines; if Medusa refuses the batch (a price, region or stock
 * rule the plan could not see), each line is retried alone so the good ones
 * still land and the rest are reported as skipped.
 */
export async function applyReorderPlan(
  plan: ReorderPlan,
  addToCart: AddToCart
): Promise<{ added: ReorderLine[]; skipped: ReorderPlan["skipped"] }> {
  const skipped = [...plan.skipped]
  if (plan.add.length === 0) return { added: [], skipped }
  try {
    await addToCart(plan.add.map((l) => ({ variant_id: l.variant_id, quantity: l.quantity })))
    return { added: plan.add, skipped }
  } catch {
    const added: ReorderLine[] = []
    for (const line of plan.add) {
      try {
        await addToCart([{ variant_id: line.variant_id, quantity: line.quantity }])
        added.push(line)
      } catch {
        skipped.push({
          product_id: line.product_id,
          title: line.title,
          variant_title: line.variant_title,
          quantity: line.quantity,
          reason: "could_not_add",
        })
      }
    }
    return { added, skipped }
  }
}

type CartRow = {
  id: string
  sales_channel_id?: string | null
  customer_id?: string | null
  completed_at?: string | Date | null
  payment_collection?: { payment_sessions?: { provider_id?: string | null; status?: string | null; data?: Record<string, unknown> | null }[] | null } | null
}

const CART_FIELDS = [
  "id",
  "sales_channel_id",
  "customer_id",
  "completed_at",
  "payment_collection.payment_sessions.provider_id",
  "payment_collection.payment_sessions.status",
  "payment_collection.payment_sessions.data",
]

export type ReorderResult = {
  cart_id: string
  cart_created: boolean
  added: ReorderLine[]
  adjusted: ReorderPlan["adjusted"]
  skipped: ReorderPlan["skipped"]
}

/**
 * One-tap reorder: puts the still-available lines of one of the signed-in
 * customer's past orders into their current cart.
 *
 * Cart: the given `cart_id` (must be open and either the customer's or an
 * anonymous one), else the customer's newest open cart, else a new cart in
 * the store region. Lines go in through Medusa's `addToCartWorkflow`, the same
 * core flow behind POST /store/carts/:id/line-items, so pricing, stock
 * validation and the cart hooks all apply. A cart whose crypto payment is
 * being confirmed stays locked, as on the normal cart routes. A cart that was
 * paid at the main store counts as completed.
 */
export async function reorderIntoCart(
  scope: Scope,
  input: { customer_id: string; order_id: string; cart_id?: string | null; sales_channel_id?: string | null; sales_channel_ids?: string[] }
): Promise<ReorderResult> {
  const query = scope.resolve<QueryLike>(ContainerRegistrationKeys.QUERY)

  const { data: orders } = await query.graph({
    entity: "order",
    fields: ORDER_FIELDS,
    filters: { id: input.order_id, customer_id: input.customer_id },
    pagination: { take: 1 },
  })
  const order = (orders as RawOrder[])[0]
  // Someone else's order looks exactly like a missing one.
  if (!order) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Order not found")
  }
  if (order.status === "draft" || isCancelledBeforePayment(order)) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This order was cancelled before payment and cannot be reordered", REORDER_REFUSED_CODE)
  }

  const full = await getSnapshot(scope)
  const channels = input.sales_channel_ids ?? (input.sales_channel_id ? [input.sales_channel_id] : full.sales_channel_id ? [full.sales_channel_id] : [])
  let cartId = input.cart_id ?? null
  let created = false
  let cartChannel: string | null = null
  if (cartId) {
    const { data } = await query.graph({ entity: "cart", fields: CART_FIELDS, filters: { id: cartId } })
    const cart = (data as CartRow[])[0]
    if (!cart || cart.completed_at || (cart.customer_id && cart.customer_id !== input.customer_id) || (await paidAtMainStore(scope, cart.id))) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "Cart not found")
    }
    if (cartIsLocked(cart)) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, CART_LOCKED_MESSAGE, REORDER_REFUSED_CODE)
    cartChannel = cart.sales_channel_id ?? null
  } else {
    const { data } = await query.graph({
      entity: "cart",
      fields: CART_FIELDS,
      // Only a cart in one of the key's channels is reused; a null-channel cart never matches.
      filters: { customer_id: input.customer_id, completed_at: null, sales_channel_id: channels },
      pagination: { take: 1, order: { created_at: "DESC" } },
    })
    const cart = (data as CartRow[])[0]
    if (cart && !(await paidAtMainStore(scope, cart.id))) {
      if (cartIsLocked(cart)) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, CART_LOCKED_MESSAGE, REORDER_REFUSED_CODE)
      cartId = cart.id
      cartChannel = cart.sales_channel_id ?? null
    }
  }

  const channel = cartChannel ?? channels[0]
  if (!channel || !channels.includes(channel)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "The cart requires a publishable-key sales channel")
  }
  // A product unpublished since the snapshot was built is "no longer sold", not an add that fails.
  const lineProducts = resolveOrderLines(order, full).map((l) => l.product_id)
  const snapshot = await loadCurrentCatalog(scope, full, lineProducts, [channel])
  const planned = resolveOrderLines(order, snapshot)
  const variantIds = planned.flatMap((l) => (l.variant_id ? [l.variant_id] : []))
  const live = await loadLiveVariants(scope, snapshot, variantIds)
  const plan = planReorder(order, snapshot, live)

  if (!cartId) {
    if (plan.add.length === 0) {
      // Nothing to add: do not create an empty cart just to report that.
      return { cart_id: "", cart_created: false, added: [], adjusted: [], skipped: plan.skipped }
    }
    if (!snapshot.region_id) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "No store region is configured")
    }
    const { result } = await createCartWorkflow(scope as never).run({
      input: {
        region_id: snapshot.region_id,
        customer_id: input.customer_id,
        sales_channel_id: channel,
      },
    })
    cartId = (result as { id: string }).id
    created = true
  }

  const finalCartId = cartId
  const { added, skipped } = await applyReorderPlan(plan, async (lines) => {
    await addToCartWorkflow(scope as never).run({
      input: { cart_id: finalCartId, items: lines },
    })
  })
  const addedIds = new Set(added.map((l) => l.variant_id))
  return {
    cart_id: finalCartId,
    cart_created: created,
    added,
    adjusted: plan.adjusted.filter((l) => addedIds.has(l.variant_id)),
    skipped,
  }
}
