import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { DEALS_MODULE } from "../../modules/deals"
import type DealsModuleService from "../../modules/deals/service"
import { sessionLocksCart } from "../../modules/crypto-payment/lib/cart-lock"
import { repriceBundles } from "../deals/reprice"
import { checkBundles, type CartItemForBundles } from "../deals/guard"
import type { DealConfig } from "../deals/config"
import { FIRST_ORDER_PROMOTION_CODE, firstOrderShippingApplies } from "./first-order"
import { isFirstOrderForBuyer } from "./first-order-store"
import { amountToCents } from "./money"
import { orderMinimumDollars, orderMinimumProblem } from "./order-minimum"
import { appliedPaymentAdjustments, checkPaymentPricing, PAYMENT_PRICING_STALE_MESSAGE } from "./payment-method"
import { itemTotalFloorCents, loadTierPrices, SHIPPING_TIER_STALE_MESSAGE, shippingAdjustmentsExceedAmount, shippingTierMismatches } from "./shipping-tier"
import { overCapCodes } from "./promotion-caps"
import { DEFAULT_DEALS_FEES_SETTINGS, DealsFeesSettings } from "./settings"
import { loadDealsFeesSettings } from "./settings-store"

// The "Deals & fees" part of runCheckoutGuards (src/lib/checkout-validation.ts): everything here is re-derived
// from the cart as the server stored it, never from anything the browser sent.
//
// TWO KINDS OF CHECK, and the rule that separates them: money that has moved is never refused by a business rule.
//  - INTEGRITY (always): exactly one correct payment-method line, every payable session for the cart total to the cent,
//    every custom-priced line a whole bundle the server signed.
//  - LIVENESS (only while no money has moved): first-order eligibility, promotion caps, the deal still live and unedited,
//    the payment-method rate as it is NOW.
// "Money has moved" = a crypto session holding a submitted/mined/verified transaction (the cart lock) or a payment
// session already authorized or captured (a Cash App retry). At completion the first processable OctoSwitch
// session also counts: the plugin has verified the gateway payment before completing its pending native session.
// Such a cart is checked against its recorded rates and prices; changed liveness rules are only logged for staff (ids only).
// The same function also runs BEFORE money can move (crypto quote, OctoSwitch review and payment session), see pre-money.ts.

type Adjustment = { id?: string; item_id?: string | null; code?: string | null; amount?: unknown }

export type CartForPricingGuard = {
  id: string
  email?: string | null
  customer_id?: string | null
  customer?: { id?: string | null } | null
  total?: unknown
  currency_code?: string | null
  item_total?: unknown
  item_subtotal?: unknown
  shipping_total?: unknown
  credit_lines?: Array<{ reference?: string | null; reference_id?: string | null; amount?: unknown; metadata?: Record<string, unknown> | null }> | null
  items?: Array<CartItemForBundles & { adjustments?: Adjustment[] | null }> | null
  shipping_methods?: Array<{ id?: string; amount?: unknown; shipping_option_id?: string | null; adjustments?: Adjustment[] | null }> | null
  payment_collection?: {
    payment_sessions?: Array<{ provider_id?: string | null; status?: string | null; amount?: unknown; data?: Record<string, unknown> | null } | null> | null
  } | null
}

const PROCESSABLE = new Set(["pending", "requires_more", "authorized", "captured", "pending_authorization"])
const PAID = new Set(["authorized", "captured"])

function refuse(message: string): never {
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message, "shopper_refusal")
}

function logStaff(container: Pick<MedusaContainer, "resolve">, message: string) {
  try {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { warn?: (m: string) => void } | undefined
    logger?.warn?.(message)
  } catch {
    // No logger in this container (a unit test): nothing to write.
  }
}

/** The recorded line, as the settings it was priced with (so it is judged by its own rate, not today's). */
function settingsFromRecorded(recorded: { kind: "discount" | "fee"; percent: number | null } | undefined): DealsFeesSettings {
  if (recorded?.percent && recorded.kind === "discount") {
    return { ...DEFAULT_DEALS_FEES_SETTINGS, crypto_discount_enabled: true, crypto_discount_percent: recorded.percent }
  }
  if (recorded?.percent && recorded.kind === "fee") {
    return { ...DEFAULT_DEALS_FEES_SETTINGS, cashapp_fee_enabled: true, cashapp_fee_percent: recorded.percent }
  }
  return DEFAULT_DEALS_FEES_SETTINGS
}

type SessionForMoney = { provider_id?: string | null; status?: string | null; data?: Record<string, unknown> | null }

/** Pre-payment boundary. Completion extends it for the plugin's still-pending native card session below. */
export function cartMoneyHasMoved(allSessions: Array<SessionForMoney | null> | null | undefined): boolean {
  const sessions = (allSessions ?? []).filter((s): s is SessionForMoney => !!s && PROCESSABLE.has(String(s.status)))
  return sessions.some((s) => sessionLocksCart({ provider_id: s.provider_id, status: s.status, data: s.data }) || PAID.has(String(s.status)))
}

/** Completion only: the plugin authorizes externally before completing its still-pending native session.
 * Medusa authorizes the first processable session; an unused card session later in the list does not qualify.
 * No payment status is changed here. An unpaid card still fails the provider's trusted authorization operation.
 */
export function cartMoneyHeldAtCompletion(allSessions: Array<SessionForMoney | null> | null | undefined): boolean {
  if (cartMoneyHasMoved(allSessions)) {
    return true
  }
  const first = (allSessions ?? []).find((s) => !!s && PROCESSABLE.has(String(s.status)))
  return String(first?.provider_id ?? "").startsWith("pp_octopay")
}

export async function assertDealsAndFeesRules(container: Pick<MedusaContainer, "resolve">, cart: CartForPricingGuard, options: { phase?: "before-payment" | "completion" } = {}): Promise<void> {
  const settings = await loadDealsFeesSettings(container)

  const sessions = (cart.payment_collection?.payment_sessions ?? []).filter(
    (s): s is NonNullable<typeof s> => !!s && PROCESSABLE.has(String(s.status))
  )
  const moneyMoved = options.phase === "completion" ? cartMoneyHeldAtCompletion(sessions) : cartMoneyHasMoved(sessions)

  // INTEGRITY 1: the payment-method line is exactly what the chosen provider carries (now, or as recorded once money moved),
  // and every payable session is for the cart total (the displayed total is the charged total).
  const totalCents = amountToCents(cart.total)
  const appliedLines = appliedPaymentAdjustments(cart.credit_lines, amountToCents)
  const pricing = checkPaymentPricing({
    providers: sessions.map((s) => s.provider_id ?? ""),
    appliedLines,
    itemTotalCents: amountToCents(cart.item_total),
    shippingTotalCents: amountToCents(cart.shipping_total),
    settings: moneyMoved ? settingsFromRecorded(appliedLines[0]) : settings,
  })
  if (!pricing.ok) {
    refuse(pricing.message)
  }
  if (totalCents > 0 && sessions.some((s) => amountToCents(s.amount) !== totalCents)) {
    refuse(PAYMENT_PRICING_STALE_MESSAGE)
  }

  // 1b: no shipping method's adjustments add up to more than its amount (shipping total >= 0). Medusa does not clamp, so a
  // stale shipping promotion adjustment would silently lower the cart total below what was sold. A business rule like the
  // others: refused only while no money has moved; once it has, it is logged and the cart completes at its recorded price.
  if (shippingAdjustmentsExceedAmount(cart.shipping_methods ?? [])) {
    if (!moneyMoved) {
      refuse(SHIPPING_TIER_STALE_MESSAGE)
    }
    logStaff(container, `[deals-fees] shipping adjustments above the shipping amount after money moved on cart ${cart.id}; completing at the recorded price`)
  }

  const items = cart.items ?? []
  const hasBundles = items.some((i) => i.is_custom_price === true || (i.metadata && "bundle" in i.metadata))
  let deals = new Map<string, DealConfig>()
  if (hasBundles) {
    const service = container.resolve(DEALS_MODULE) as DealsModuleService
    deals = new Map(((await service.listDeals({}, { take: 200 })) as unknown as DealConfig[]).map((d) => [d.id, d]))
  }

  // INTEGRITY 2: every custom-priced line is a signed bundle line and every bundle is whole (what it was sold as).
  if (hasBundles) {
    const integrity = checkBundles({ cartId: cart.id, items, deals, mode: "settled" })
    if (!integrity.ok) {
      refuse(integrity.message)
    }
  }

  // LIVENESS: first order, promotion caps, deals still live and unedited. Refused before money moves; only logged after.
  const problems: string[] = []

  // The minimum order (Admin > Shop settings): the items before discount codes and shipping. Refused only while no money has moved.
  const belowMinimum = orderMinimumProblem(cart.item_subtotal, orderMinimumDollars())
  if (belowMinimum) problems.push(belowMinimum)

  const hasFirstOrderShipping = (cart.shipping_methods ?? []).some((m) =>
    (m.adjustments ?? []).some((a) => a.code === FIRST_ORDER_PROMOTION_CODE)
  )
  if (hasFirstOrderShipping) {
    const first = await isFirstOrderForBuyer(container, { customerId: cart.customer_id ?? cart.customer?.id ?? null, email: cart.email })
    const applies = firstOrderShippingApplies({
      enabled: settings.first_order_free_shipping_enabled,
      thresholdCents: settings.first_order_min_subtotal_cents,
      itemSubtotalCents: amountToCents(cart.item_subtotal),
      firstOrder: first,
    })
    if (!applies) {
      problems.push("Free first-order shipping no longer applies to this order. Please review your delivery step.")
    }
  }

  // The stored shipping price must be the tier of the settled item_total (Medusa prices shipping before it updates promotions).
  const tierMethods = (cart.shipping_methods ?? []).filter((m) => m.id && m.shipping_option_id && m.amount !== undefined && m.amount !== null)
  if (tierMethods.length) {
    const optionIds = [...new Set(tierMethods.map((m) => m.shipping_option_id as string))]
    const { prices: tierPrices, ok: tierPricesRead } = await loadTierPrices(container, optionIds)
    // A failed price read cannot prove the stored price: refuse before money moves (problems are only logged afterwards).
    if (!tierPricesRead || shippingTierMismatches(tierMethods, tierPrices, cart.currency_code, itemTotalFloorCents(cart.item_total)).length) {
      problems.push(SHIPPING_TIER_STALE_MESSAGE)
    }
  }

  if (settings.promotion_caps_enabled && settings.promotion_caps.length) {
    const adjustments = items.flatMap((i) =>
      (i.adjustments ?? []).map((a) => ({ id: a.id ?? "", item_id: a.item_id ?? i.id ?? null, code: a.code, amount: a.amount }))
    )
    const over = overCapCodes(adjustments, settings.promotion_caps, amountToCents)
    if (over.length) {
      problems.push(`The discount for code ${over[0]} is above its maximum. Please remove the code and apply it again.`)
    }
  }

  if (hasBundles) {
    // Freshness: only while no money has moved. A paid cart is judged by the price it was sold at, and its completion must
    // never depend on a catalog read.
    const repriced = moneyMoved ? undefined : await repriceBundles(container, cart.id, items, deals)
    const live = checkBundles({ cartId: cart.id, items, deals, mode: "live", repriced })
    if (!live.ok) {
      problems.push(live.message)
    }
  }

  if (problems.length) {
    if (!moneyMoved) {
      refuse(problems[0])
    }
    // Money has moved: the order is completed, staff are told which rule changed (ids and rule names only).
    logStaff(
      container,
      `[deals-fees] rule changed after money moved on cart ${cart.id}; order completed at the recorded price. Changed: ${problems.length} rule(s): ${problems.join(" | ")}`
    )
  }
}
