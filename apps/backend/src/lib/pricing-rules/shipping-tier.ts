import type { MedusaContainer } from "@medusajs/framework/types"
import { ComputedActions, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { cartMoneyHasMoved } from "./guard"
import { buildPromotionContext } from "../promotion-context"
import { amountToCents, centsToAmount } from "./money"

// Shipping is priced by Medusa from price rules on `item_total` (see setup-store.ts). Medusa's refresh runs
// the shipping refresh BEFORE the promotion update, so the tier can be read from stale adjustments. This module
// recomputes the tier from the SETTLED item_total, the way Medusa picks a price: among the prices whose rules all
// hold, the one with the most rules, then the lowest amount.

export type TierPrice = {
  currency_code?: string | null
  amount?: unknown
  price_rules?: Array<{ attribute?: string | null; operator?: string | null; value?: unknown }> | null
}

/** Item total in whole cents for the tier boundary: FLOORED, never rounded up. Medusa compares the raw decimal against the
 * price rule, so 98.996 is under $99; rounding it half-up would put the cart in the cheaper tier. Settle and guard share it. */
export function itemTotalFloorCents(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  // Go through micro-dollars first so 99.99 (9998.999...) floors to 9999, not 9998.
  return Math.floor(Math.round(n * 1e6) / 1e4)
}

export const SHIPPING_TIER_STALE_MESSAGE = "Shipping changed. Please review your cart."

const holds = (operator: string, total: number, value: number): boolean | null => {
  switch (operator) {
    // Only gte and lt: the item total is floored to whole cents, which matches Medusa's raw-decimal comparison for these two
    // operators. For gt, lte and eq it would not (lte 99 at 99.004), so those tiers are not judged and the method is left alone.
    case "gte":
      return total >= value
    case "lt":
      return total < value
    default:
      return null
  }
}

/** The tier fee in cents for this item total, or null when the prices cannot be judged (unreadable rule, no match). */
export function expectedShippingCents(prices: TierPrice[] | null | undefined, currencyCode: string | null | undefined, itemTotalCents: number): number | null {
  if (!prices?.length || !currencyCode) {
    return null
  }
  let best: { rules: number; cents: number } | null = null
  for (const price of prices) {
    if ((price.currency_code ?? "").toLowerCase() !== currencyCode.toLowerCase()) continue
    const cents = amountToCents(price.amount)
    if (price.amount === null || price.amount === undefined || !Number.isFinite(Number(price.amount)) || cents < 0) continue
    const rules = price.price_rules ?? []
    let ok = true
    for (const rule of rules) {
      const value = Number(rule.value)
      const result = rule.attribute === "item_total" && Number.isFinite(value) ? holds(String(rule.operator), itemTotalCents, Math.round(value * 100)) : null
      if (result === null) {
        return null // a condition this check cannot judge: leave the method alone
      }
      if (!result) {
        ok = false
        break
      }
    }
    if (!ok) continue
    if (!best || rules.length > best.rules || (rules.length === best.rules && cents < best.cents)) {
      best = { rules: rules.length, cents }
    }
  }
  return best ? best.cents : null
}

export type ShippingMethodForTier = { id?: string; amount?: unknown; shipping_option_id?: string | null }
type Query = { graph(args: Record<string, unknown>): Promise<{ data: unknown[] }> }

export type TierPricesResult = { prices: Map<string, TierPrice[]>; ok: boolean }

/** Prices (with their item_total rules) of the given shipping options, by option id. `ok` is false when the read failed
 * (the map is then empty): the completion guard refuses before money moves, the settle step stays fail-open. */
export async function loadTierPrices(container: Pick<MedusaContainer, "resolve">, optionIds: string[]): Promise<TierPricesResult> {
  const out = new Map<string, TierPrice[]>()
  if (!optionIds.length) return { prices: out, ok: true }
  try {
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as Query
    const { data } = await query.graph({
      entity: "shipping_option",
      fields: ["id", "prices.amount", "prices.currency_code", "prices.price_rules.attribute", "prices.price_rules.operator", "prices.price_rules.value"],
      filters: { id: optionIds },
    })
    for (const row of data as Array<{ id: string; prices?: TierPrice[] | null }>) {
      out.set(row.id, row.prices ?? [])
    }
  } catch {
    return { prices: out, ok: false }
  }
  return { prices: out, ok: true }
}

export type ShippingTierMismatch = { id: string; storedCents: number; expectedCents: number }

/** Methods whose stored price disagrees with the tier of the settled item total. */
export function shippingTierMismatches(
  methods: ShippingMethodForTier[],
  tierPrices: Map<string, TierPrice[]>,
  currencyCode: string | null | undefined,
  itemTotalCents: number
): ShippingTierMismatch[] {
  const out: ShippingTierMismatch[] = []
  for (const m of methods) {
    if (!m.id || !m.shipping_option_id || m.amount === null || m.amount === undefined) continue
    const expected = expectedShippingCents(tierPrices.get(m.shipping_option_id), currencyCode, itemTotalCents)
    if (expected === null) continue
    const stored = amountToCents(m.amount)
    if (stored !== expected) out.push({ id: m.id, storedCents: stored, expectedCents: expected })
  }
  return out
}

/** True when any shipping method's adjustments add up to more than its amount (shipping total would go negative). */
export function shippingAdjustmentsExceedAmount(methods: Array<{ amount?: unknown; adjustments?: Array<{ amount?: unknown } | null> | null }>): boolean {
  return methods.some((m) => {
    if (m.amount === null || m.amount === undefined) return false
    const sum = (m.adjustments ?? []).reduce((acc, a) => acc + (a ? amountToCents(a.amount) : 0), 0)
    return sum > amountToCents(m.amount)
  })
}

export type RederivePromotions = (container: MedusaContainer, cartId: string) => Promise<void>

// The fields Medusa's own promotion update reads (core-flows `cartFieldsForRefreshSteps`), so computeActions sees the same cart.
const PROMOTION_CART_FIELDS = [
  "id", "email", "currency_code", "quantity", "subtotal", "original_item_total", "item_total", "locale", "total",
  "original_item_subtotal", "item_subtotal", "shipping_subtotal", "region_id", "metadata", "completed_at", "sales_channel_id",
  "region.*", "items.*", "items.product.id", "items.product.is_giftcard", "items.product.collection_id", "items.product.categories.id",
  "items.product.tags.id", "items.product.type_id", "items.product.weight", "items.variant.id", "items.variant.product.id",
  "items.variant.product.shipping_profile.id", "items.variant.weight", "items.variant.length", "items.variant.height",
  "items.variant.width", "items.variant.material", "items.adjustments.*", "items.tax_lines.*", "shipping_address.*",
  "shipping_methods.*", "shipping_methods.adjustments.*", "shipping_methods.tax_lines.*",
  "shipping_methods.shipping_option.shipping_option_type_id", "shipping_methods.shipping_option.shipping_profile_id",
  "customer.*", "customer.groups.*", "promotions.id", "promotions.code",
]

type ShippingAdjustmentApi = {
  addShippingMethodAdjustments(data: Array<Record<string, unknown>>): Promise<unknown>
  deleteShippingMethodAdjustments(ids: string[]): Promise<void>
}

/**
 * Re-derives ONLY the shipping-method adjustments of the cart's applied promotion codes from the cart as it is now.
 * It never starts a workflow (updateCartPromotionsWorkflow takes the cart lock that refreshCartItemsWorkflow still holds
 * while this settle hook runs, so it would wait and fail) and never touches line item adjustments (so the promotion cap
 * applied by the earlier settle step stays). Module services only: promotion `computeActions`, then the cart module's
 * shipping-method adjustment remove and add. Item actions in the computed list are ignored.
 */
export const rederiveShippingAdjustments: RederivePromotions = async (container, cartId) => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as Query
  const { data } = await query.graph({ entity: "cart", fields: PROMOTION_CART_FIELDS, filters: { id: cartId } })
  const cart = data[0] as
    | {
        id: string
        promotions?: Array<{ code?: string | null } | null> | null
        items?: Array<{ adjustments?: Array<{ code?: string | null } | null> | null } | null> | null
        shipping_methods?: Array<{ adjustments?: Array<{ code?: string | null } | null> | null } | null> | null
      }
    | undefined
  if (!cart) return
  // The applied codes come from the cart's promotions as well as from existing adjustments: a shipping promotion that earned
  // nothing at a free tier (Medusa skips a zero-subtotal method) has no adjustment to read a code from. Automatic promotions
  // (first-order free shipping) are evaluated by computeActions itself, so an empty code list is not a reason to stop.
  const codes = new Set<string>()
  for (const promo of cart.promotions ?? []) {
    if (promo?.code) codes.add(promo.code)
  }
  for (const holder of [...(cart.items ?? []), ...(cart.shipping_methods ?? [])]) {
    for (const adjustment of holder?.adjustments ?? []) {
      if (adjustment?.code) codes.add(adjustment.code)
    }
  }
  const context = await buildPromotionContext(container, cart as unknown as Parameters<typeof buildPromotionContext>[1])
  const promotion = container.resolve(Modules.PROMOTION) as unknown as {
    computeActions(codes: string[], context: Record<string, unknown>): Promise<Array<Record<string, unknown>>>
  }
  const actions = await promotion.computeActions([...codes], { ...(cart as Record<string, unknown>), ...context })
  const remove: string[] = []
  const add: Array<Record<string, unknown>> = []
  const created = actions.filter((a) => a.action === ComputedActions.ADD_SHIPPING_METHOD_ADJUSTMENT)
  let promotionIds = new Map<string, string>()
  if (created.length) {
    const { data: promotions } = await query.graph({ entity: "promotion", fields: ["id", "code"], filters: { code: [...new Set(created.map((a) => String(a.code)))] } })
    promotionIds = new Map((promotions as Array<{ id: string; code: string }>).map((p) => [p.code, p.id]))
  }
  for (const action of actions) {
    if (action.action === ComputedActions.REMOVE_SHIPPING_METHOD_ADJUSTMENT) {
      remove.push(String(action.adjustment_id))
    } else if (action.action === ComputedActions.ADD_SHIPPING_METHOD_ADJUSTMENT) {
      add.push({ code: action.code, amount: action.amount, shipping_method_id: action.shipping_method_id, promotion_id: promotionIds.get(String(action.code)) })
    }
  }
  if (!remove.length && !add.length) return
  const cartModule = container.resolve(Modules.CART) as unknown as ShippingAdjustmentApi
  if (remove.length) await cartModule.deleteShippingMethodAdjustments(remove)
  if (add.length) await cartModule.addShippingMethodAdjustments(add)
}

type PaymentCollectionForMoney = {
  payment_sessions?: Array<{ provider_id?: string | null; status?: string | null; data?: Record<string, unknown> | null } | null> | null
  payments?: Array<{ id?: string; captured_at?: unknown; canceled_at?: unknown; captures?: Array<{ id?: string }> | null }> | null
} | null

/** The completion guard's definition of "money moved" (processable sessions only, so an error, canceled or expired session
 * with a stale hash cannot freeze a cart) plus the native payment clause (a payment row that is not canceled, or has captured money). */
export function shippingMoneyMoved(collection: PaymentCollectionForMoney | undefined): boolean {
  return (
    cartMoneyHasMoved(collection?.payment_sessions) ||
    (collection?.payments ?? []).some((p) => !!p.id && (!p.canceled_at || !!p.captured_at || !!p.captures?.length))
  )
}

/**
 * Settle step: re-prices each shipping method once from the settled item total (skipped when money has moved), then (at most once) re-derives the
 * shipping-method adjustments so they match the new amount (module services only, no workflow, no cart lock, line item
 * adjustments and the promotion cap untouched). Shipping adjustments do not feed item_total, so the tier cannot flip
 * again. Idempotent.
 */
export async function settleShippingTier(container: MedusaContainer, cartId: string, rederive: RederivePromotions = rederiveShippingAdjustments): Promise<number> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as Query
  const { data } = await query.graph({
    entity: "cart",
    fields: [
      "id", "completed_at", "currency_code", "item_total", "promotions.code",
      "payment_collection.id", "payment_collection.payment_sessions.provider_id", "payment_collection.payment_sessions.status",
      "payment_collection.payment_sessions.data", "payment_collection.payments.id", "payment_collection.payments.captured_at",
      "payment_collection.payments.canceled_at", "payment_collection.payments.captures.id",
      "shipping_methods.id", "shipping_methods.amount", "shipping_methods.shipping_option_id", "shipping_methods.adjustments.amount",
    ],
    filters: { id: cartId },
  })
  const cart = data[0] as
    | {
        completed_at?: unknown
        currency_code?: string | null
        item_total?: unknown
        promotions?: Array<{ code?: string | null } | null> | null
        payment_collection?: PaymentCollectionForMoney
        shipping_methods?: Array<ShippingMethodForTier & { adjustments?: Array<{ amount?: unknown } | null> | null }> | null
      }
    | undefined
  const methods = cart?.shipping_methods ?? []
  if (!cart || cart.completed_at || !methods.length) return 0
  // Money has moved (an authorized or captured session or payment, committed credit payment, a held crypto cart lock): the
  // cart total must not change under it. Skip the reprice and the adjustments; the completion guard only logs a stale tier
  // then. (cart-money imports the guard, which imports this file: a function-level cycle only, used at call time.)
  if (shippingMoneyMoved(cart.payment_collection)) return 0
  const ids = [...new Set(methods.map((m) => m.shipping_option_id).filter((x): x is string => !!x))]
  const { prices } = await loadTierPrices(container, ids)
  const mismatches = shippingTierMismatches(methods, prices, cart.currency_code, itemTotalFloorCents(cart.item_total))
  const cartModule = container.resolve(Modules.CART) as unknown as { updateShippingMethods(data: Array<{ id: string; amount: number }>): Promise<unknown> }
  if (mismatches.length) {
    await cartModule.updateShippingMethods(mismatches.map((m) => ({ id: m.id, amount: centsToAmount(m.expectedCents) })))
  }
  const repriced = new Map(mismatches.map((m) => [m.id, m.expectedCents]))
  const after = methods.map((m) => ({ amount: m.id && repriced.has(m.id) ? centsToAmount(repriced.get(m.id) as number) : m.amount, adjustments: m.adjustments }))
  // Re-derive on a mismatch, an excess, or whenever the cart carries any promotion code: the amount write and the re-derive are
  // not atomic, so a retry after a failed re-derive (amount already right, adjustments stale) must still repair the cart.
  const hasCode = (cart.promotions ?? []).some((p) => !!p?.code)
  if (mismatches.length || hasCode || shippingAdjustmentsExceedAmount(after)) {
    try {
      await rederive(container, cartId)
    } catch (error) {
      // Roll the amount back so the cart is not left priced from a tier its adjustments were not re-derived for, then rethrow.
      if (mismatches.length) {
        const previous = new Map(methods.map((m) => [m.id, m.amount]))
        try {
          await cartModule.updateShippingMethods(mismatches.map((m) => ({ id: m.id, amount: Number(previous.get(m.id)) })))
        } catch {
          // keep the original failure; the guard still refuses a stale tier before money moves
        }
      }
      throw error
    }
  }
  return mismatches.length
}
