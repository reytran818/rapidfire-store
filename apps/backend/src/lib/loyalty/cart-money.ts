import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { itemDiscountSubtotalCents } from "../affiliate/order-load"
import { toCents } from "../../modules/affiliate/lib/money"
import { maxRedeemCents, type RedeemCap } from "../../modules/loyalty/lib/redeem"
import type { LoyaltySettings } from "../../modules/loyalty/lib/settings"
import { cartMoneyHeldAtCompletion } from "../pricing-rules/guard"
import { sessionLocksCart } from "../../modules/crypto-payment/lib/cart-lock"
import { STORE_CREDIT_REFERENCE, type Scope } from "./service"

// The cart as the store-credit code reads it, and the cap maths. Kept apart from cart-credit.ts (which pulls in the
// core workflows) so the checkout guard, loaded by every caller of runCheckoutGuards, stays light and safe to import
// anywhere, unit tests included.

export const CART_CREDIT_FIELDS = [
  "id",
  "customer_id",
  "completed_at",
  "currency_code",
  "total",
  "item_subtotal",
  "items.discount_subtotal",
  "credit_line_total",
  "credit_lines.id",
  "credit_lines.amount",
  "credit_lines.reference",
  "credit_lines.reference_id",
  "payment_collection.id",
  "payment_collection.payment_sessions.provider_id",
  "payment_collection.payment_sessions.status",
  "payment_collection.payment_sessions.data",
  "payment_collection.payments.id",
  "payment_collection.payments.captured_at",
  "payment_collection.payments.canceled_at",
  "payment_collection.payments.captures.id",
]

export type CartForCredit = {
  id: string
  customer_id?: string | null
  completed_at?: Date | string | null
  currency_code?: string | null
  total?: unknown
  item_subtotal?: unknown
  items?: Array<{ discount_subtotal?: unknown } | null> | null
  credit_line_total?: unknown
  credit_lines?: Array<{ id?: string; amount?: unknown; reference?: string | null; reference_id?: string | null } | null> | null
  payment_collection?: {
    id?: string
    payments?: Array<{ id?: string; captured_at?: unknown; canceled_at?: unknown; captures?: Array<{ id?: string }> }> | null
    payment_sessions?: Array<{ provider_id?: string | null; status?: string | null; data?: Record<string, unknown> | null } | null> | null
  } | null
}

type Query = { graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{ data: unknown[] }> }

export async function loadCartForCredit(scope: Scope, cartId: string): Promise<CartForCredit | null> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
  const { data } = await query.graph({ entity: "cart", fields: CART_CREDIT_FIELDS, filters: { id: cartId } })
  return (data[0] as CartForCredit | undefined) ?? null
}

export type CreditLineView = { id: string; cents: number; hold_id: string | null }

export function storeCreditLinesOf(cart: Pick<CartForCredit, "credit_lines">): CreditLineView[] {
  return (cart.credit_lines ?? [])
    .filter((l): l is NonNullable<typeof l> => !!l && l.reference === STORE_CREDIT_REFERENCE)
    .map((l) => ({ id: String(l.id), cents: toCents(l.amount), hold_id: l.reference_id ?? null }))
}

export type CartMoney = {
  /** Item subtotal after discounts and before store credit. */
  itemBasisCents: number
  /** Cart total with no store credit applied. */
  totalBeforeCreditCents: number
  appliedCents: number
}

export function cartMoney(cart: CartForCredit): CartMoney {
  const applied = storeCreditLinesOf(cart).reduce((sum, l) => sum + l.cents, 0)
  return {
    itemBasisCents: Math.max(0, toCents(cart.item_subtotal) - Math.max(0, itemDiscountSubtotalCents(cart))),
    totalBeforeCreditCents: toCents(cart.total) + applied,
    appliedCents: applied,
  }
}


export function capFor(settings: LoyaltySettings, money: CartMoney, avail: { available_cents: number; clawback_cents: number }): RedeemCap {
  return maxRedeemCents({
    availableCents: avail.available_cents,
    clawbackCents: avail.clawback_cents,
    itemBasisCents: money.itemBasisCents,
    totalBeforeCreditCents: money.totalBeforeCreditCents,
    minOrderCents: settings.min_redeem_order_cents,
    maxPercent: settings.max_redeem_percent,
    minCashDueCents: settings.min_cash_due_cents,
  })
}


/** The deals boundary, plus native payment records. Pending cards qualify only at completion. */
export function creditPaymentCommitted(cart: Pick<CartForCredit, "payment_collection">, options: { phase?: "before-payment" | "completion" } = {}): boolean {
  const collection = cart.payment_collection
  return (options.phase === "completion" && cartMoneyHeldAtCompletion(collection?.payment_sessions)) ||
    (collection?.payment_sessions ?? []).some((s) => !!s && (sessionLocksCart(s) || s.status === "authorized" || s.status === "captured")) ||
    (collection?.payments ?? []).some((p) => !!p.id && (!p.canceled_at || !!p.captured_at || !!p.captures?.length))
}
