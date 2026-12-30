import { affiliateService, type Scope } from "../affiliate/service"
import { isFullyCaptured } from "../../modules/affiliate/lib/commission"
import { isLegacyOrder } from "../email/order-view"
import { toCents } from "../../modules/affiliate/lib/money"
import { friendOwedCents, orderMoney, storeCreditCentsOf, type RewardsOrder } from "../loyalty/order-load"
import { eligibleItems } from "./rules"

export function observeOrder(order: RewardsOrder, customer: string, affiliate: boolean, conflict: string | null) {
  const money = orderMoney(order)
  const owed = friendOwedCents(order)
  const canceled = order.status === "canceled"
  // "Proven" is a value that is there and says no (another customer, not completed, a guest, not USD, an imported order).
  // "Not read" is a value that a real order always has and that came back undefined or null (a relation that was not loaded).
  // Only a proven loss may take back an earned reward; a claim not yet earned treats both as ineligible, as before.
  const proven: string[] = []
  const unread: string[] = []
  const check = (name: string, value: unknown, holds: boolean, nullIsProven = false) => {
    if (value === undefined || (value === null && !nullIsProven)) unread.push(name)
    else if (!holds) proven.push(name)
  }
  const cart = order.cart
  if (!cart?.id) unread.push("cart")
  else {
    // A null completion time is a cart that was not completed; an absent one was not read.
    check("cart_completed", cart.completed_at, !!cart.completed_at, true)
    check("cart_customer", cart.customer_id, cart.customer_id === customer, true)
  }
  check("order_customer", order.customer_id, order.customer_id === customer, true)
  if (order.customer == null) unread.push("customer")
  else check("has_account", order.customer.has_account, order.customer.has_account === true)
  check("currency", order.currency_code || undefined, order.currency_code === "usd")
  if (isLegacyOrder({ metadata: order.metadata ?? null, custom_display_id: order.custom_display_id ?? null } as never)) proven.push("legacy")
  const eligible = !proven.length && !unread.length
  const createdAt = new Date(order.created_at)
  return {
    orderId: order.id, orderedAt: createdAt, eligible, unread: !proven.length && unread.length > 0,
    itemsUnread: money.itemSubtotalCents === 0 && !order.items?.length, affiliate, conflict, canceled,
    paidAt: !canceled && owed !== null && isFullyCaptured(owed, money.capturedCents) ? money.lastCapturedAt : null,
    readable: order.cart?.total != null,
    coveredAt: order.cart?.total != null && isFullyCaptured(toCents(order.cart.total), money.capturedCents) ? money.lastCapturedAt : null,
    remaining: eligibleItems(money, storeCreditCentsOf(order)),
  }
}

export async function affiliateOwnsOrder(scope: Scope, order: RewardsOrder) {
  // A completed cart cannot acquire a new affiliate attribution. Reserve it for affiliates
  // even if their subscriber is late, the code has expired or its commission was refused.
  const affiliates = affiliateService(scope)
  const attributed = order.cart?.id && (await affiliates.listAffiliateCartAttributions({ cart_id: order.cart.id }, { take: 1 })).length
  return !!attributed || !!(await affiliates.listAffiliateReferrals({ order_id: order.id }, { take: 1 })).length
}

// A timestamp that is not a date was not read; one before the claim joined is a proven loss.
export function joinedCheck(facts: { eligible: boolean; unread?: boolean; orderedAt?: Date; paidAt: Date | null }, joinedAt: Date) {
  const early = (at: Date | null | undefined) => at != null && !Number.isNaN(at.getTime()) && at < joinedAt
  const blank = (at: Date | null | undefined) => at != null && Number.isNaN(at.getTime())
  if (!facts.eligible) return
  if (early(facts.orderedAt) || early(facts.paidAt)) facts.eligible = false
  else if (blank(facts.orderedAt) || blank(facts.paidAt)) { facts.eligible = false; facts.unread = true }
}
