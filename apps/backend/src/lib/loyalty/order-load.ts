import { BigNumber, ContainerRegistrationKeys, getLineItemTotals, MathBN, Modules, OrderChangeStatus, OrderChangeType } from "@medusajs/framework/utils"
import { toCents } from "../../modules/affiliate/lib/money"
import { AFFILIATE_ORDER_FIELDS, orderMoney as affiliateOrderMoney, type RawAffiliateOrder } from "../affiliate/order-load"
import { remainingReward, type RewardReturn, type RewardRefund } from "../../modules/loyalty/lib/earn"
import { allocationFromRefund, type RefundAllocation } from "../../modules/loyalty/lib/refund-allocation"
import { receivedUnits, type ReceiptRound } from "../../modules/loyalty/lib/return-receipts"
import { STORE_CREDIT_REFERENCE, type Scope } from "./service"

// The order as the rewards maths needs it. It reuses the affiliate programme's order reader, so "paid" (captured in
// full, not cancelled; Cash App only after Mark paid, crypto after verification) and captured/refunded cash totals
// agree. Rewards additionally load each refund allocation and use item discounts for returned-item value.
// Never name a field of nested items here (like "returns.items.id"): Medusa then gives the order's own items back without
// their quantity, and the order total shrinks to the delivery fee, so no paid order would ever earn anything.
export const REWARDS_ORDER_FIELDS = [
  ...AFFILIATE_ORDER_FIELDS,
  "cart.customer_id",
  "cart.completed_at",
  "cart.total",
  "payment_collections.payments.id",
  "item_discount_total",
  "items.id",
  "items.is_tax_inclusive",
  "items.tax_lines.rate",
  "items.adjustments.amount",
  "items.adjustments.is_tax_inclusive",
  "shipping_tax_total",
  "payment_collections.payments.refunds.id",
  "payment_collections.payments.refunds.amount",
  "payment_collections.payments.refunds.metadata",
  "payment_collections.payments.refunds.note",
  "customer.id",
  "customer.has_account",
  "credit_lines.amount",
  "credit_lines.reference",
  "credit_lines.reference_id",
]

/** `received_quantity` is everything received on this return so far, in however many rounds. */
type ReturnLine = { id: string; item_id: string; quantity: unknown; received_quantity: unknown }

type Refund = { id: string; amount?: unknown; metadata?: Record<string, unknown> | null; note?: string | null }

export type RewardsOrder = Omit<RawAffiliateOrder, "items" | "payment_collections" | "cart"> & {
  cart?: { id?: string | null; customer_id?: string | null; completed_at?: Date | string | null; total?: unknown } | null
  payment_collections?: Array<NonNullable<NonNullable<RawAffiliateOrder["payment_collections"]>[number]> & {
    payments?: Array<{ id?: string; refunds?: Refund[] | null; captures?: Array<{ created_at?: Date | string | null } | null> | null } | null> | null
  } | null> | null
  customer?: { id?: string; has_account?: boolean | null } | null
  items?: Array<NonNullable<NonNullable<RawAffiliateOrder["items"]>[number]> & {
    id?: string
    is_tax_inclusive?: boolean
    tax_lines?: Array<{ rate: number }>
    adjustments?: Array<{ amount: number; is_tax_inclusive?: boolean }>
  } | null> | null
  returns?: Array<{ id: string; canceled_at?: Date | string | null; items?: ReturnLine[] }>
  shipping_tax_total?: unknown
  item_discount_total?: unknown
  credit_lines?: Array<{ amount?: unknown; reference?: string | null; reference_id?: string | null } | null> | null
}

export async function loadRewardsOrder(scope: Scope, orderId: string): Promise<RewardsOrder | null> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{ data: unknown[] }>
  }
  const { data } = await query.graph({ entity: "order", fields: REWARDS_ORDER_FIELDS, filters: { id: orderId } })
  const order = data[0] as RewardsOrder | undefined
  if (!order) return null
  // The returns come straight from the order module, naming only what is used: without the two fields of the first read
  // Medusa adds the whole order to every return, which takes seconds on a big order while its refund lock is held.
  const orders = scope.resolve<{
    listReturns(filters: { order_id: string }, config: { select: string[] }): Promise<Array<{ id: string; canceled_at?: Date | string | null }>>
    listReturnItems(filters: { return_id: string[] }, config: { select: string[] }): Promise<Array<ReturnLine & { return_id: string }>>
    listOrderChanges(filters: { return_id: string[]; change_type: string; status: string }, config: { select: string[]; relations: string[] }): Promise<ReceiptRound[]>
  }>(Modules.ORDER)
  const returns = await orders.listReturns({ order_id: orderId }, { select: ["id", "canceled_at"] })
  if (!returns.length) return { ...order, returns: [] }
  const return_id = returns.map((row) => row.id)
  const lines = await orders.listReturnItems({ return_id }, { select: ["id", "item_id", "return_id", "quantity", "received_quantity"] })
  const rounds = await orders.listOrderChanges({ return_id, change_type: OrderChangeType.RETURN_RECEIVE, status: OrderChangeStatus.CONFIRMED },
    { select: ["return_id", "actions.action", "actions.details"], relations: ["actions"] })
  return { ...order, returns: returns.map((row) => ({ ...row,
    items: lines.filter((line) => line.return_id === row.id).map((line) => ({ ...line, received_quantity: receivedUnits(line, rounds) })) })) }
}

/** Store credit paid on the order, in cents (only credit lines carrying our reference; Medusa also books refunds as credit lines). */
export function storeCreditCentsOf(order: Pick<RewardsOrder, "credit_lines">): number {
  let total = 0
  for (const line of order.credit_lines ?? []) {
    if (line?.reference === STORE_CREDIT_REFERENCE) {
      total += toCents(line.amount)
    }
  }
  return total
}

export function storeCreditLineOf(order: Pick<RewardsOrder, "credit_lines">): { cents: number; holdId: string | null } | null {
  const lines = (order.credit_lines ?? []).filter((l) => l?.reference === STORE_CREDIT_REFERENCE)
  if (!lines.length) {
    return null
  }
  return { cents: storeCreditCentsOf(order), holdId: lines[0]?.reference_id ?? null }
}

/** A payment made before activation never creates retroactive rewards. */
export function paidBeforeRewards(order: RewardsOrder, enabledSince: Date | string | null | undefined): boolean {
  const capturedAt = affiliateOrderMoney(order).lastCapturedAt
  const since = enabledSince instanceof Date ? enabledSince : enabledSince ? new Date(enabledSince) : null
  return !!capturedAt && !!since && capturedAt.getTime() < since.getTime()
}

/** Shipping excludes its tax, which belongs in the separate tax allocation. */
export function shippingValueCentsOf(order: RewardsOrder): number {
  return Math.max(0, toCents(order.shipping_total) - toCents(order.shipping_tax_total))
}

function originalItemMoney(order: RewardsOrder) {
  const items = order.items ?? []
  // The complete graph projection supplies the original line quantity, adjustments and tax inclusion.
  if (!items.length || !items.every((item) => item && typeof item.is_tax_inclusive === "boolean")) return null
  let subtotal = MathBN.convert(0)
  let discount = MathBN.convert(0)
  let tax = MathBN.convert(0)
  const lines = new Map<object, { quantity: number; value: ReturnType<typeof MathBN.convert> }>()
  for (const item of items) {
    if (!item) continue
    const quantity = Number(item.detail?.quantity ?? item.quantity ?? 0)
    if (quantity <= 0) continue
    // Omit lifecycle detail so Medusa calculates the original totals instead of the remaining quantities.
    const totals = getLineItemTotals({
      id: "rewards-line", unit_price: new BigNumber(Number(item.unit_price ?? 0)), quantity: new BigNumber(quantity),
      is_tax_inclusive: item.is_tax_inclusive, tax_lines: item.tax_lines ?? [], adjustments: item.adjustments ?? [],
    }, {})
    lines.set(item, { quantity, value: MathBN.sub(totals.subtotal, totals.discount_subtotal) })
    subtotal = MathBN.add(subtotal, totals.subtotal)
    discount = MathBN.add(discount, totals.discount_subtotal)
    tax = MathBN.add(tax, totals.tax_total)
  }
  const cents = (value: ReturnType<typeof MathBN.convert>) => MathBN.mult(value, 100).integerValue(4).toNumber()
  return { itemSubtotalCents: cents(subtotal), discountSubtotalCents: cents(discount), taxCents: cents(tax), lines }
}

export function taxValueCentsOf(order: RewardsOrder): number {
  const original = originalItemMoney(order)
  return original ? original.taxCents + toCents(order.shipping_tax_total) : toCents(order.tax_total)
}

/** Return-line identity is the overlap key, including requested lines not yet received. */
export function rewardReturnsOf(order: RewardsOrder, itemValueCents?: number): RewardReturn[] {
  const original = originalItemMoney(order)
  const money = affiliateOrderMoney(order)
  const itemSubtotal = original?.itemSubtotalCents ?? money.itemSubtotalCents
  const discount = original?.discountSubtotalCents ?? toCents(order.item_discount_total ?? order.discount_subtotal)
  const basis = itemValueCents ?? Math.max(0, itemSubtotal - discount)
  const lines = (order.items ?? []).flatMap((item, index) => {
    if (!item) return []
    const quantity = Number(item.detail?.quantity ?? item.quantity ?? 0)
    if (quantity <= 0) return []
    const line = original?.lines.get(item)
    const value = line?.value ?? MathBN.mult(Number(item.unit_price ?? 0) * quantity,
      itemSubtotal > 0 ? MathBN.div(Math.max(0, itemSubtotal - discount), itemSubtotal) : 0)
    return [{ item, quantity, value, key: item.id ?? String(index) }]
  }).sort((a, b) => a.key.localeCompare(b.key))
  const totalValue = MathBN.sum(...lines.map((line) => line.value))
  const observations: RewardReturn[] = []
  let cumulativeValue = MathBN.convert(0)
  let allocatedCents = 0
  for (const { item, quantity, value } of lines) {
    // Partition the stored aggregate basis, rather than rounding every line independently.
    // Stable item IDs keep each line's cents unchanged by graph order or later receipts.
    cumulativeValue = MathBN.add(cumulativeValue, value)
    const cumulativeCents = MathBN.gt(totalValue, 0)
      ? MathBN.div(MathBN.mult(cumulativeValue, basis), totalValue).integerValue(4).toNumber() : 0
    const lineCents = cumulativeCents - allocatedCents
    allocatedCents = cumulativeCents
    const valueFor = (count: number, rounding: 2 | 4 = 4) => MathBN.div(MathBN.mult(lineCents, count), quantity).integerValue(rounding).toNumber()
    const returnLines = (order.returns ?? [])
      .flatMap((row) => (row.items ?? []).map((line) => ({ ...line, canceled: !!row.canceled_at }))).filter((row) => row.item_id === item.id)
      .sort((a, b) => a.id.localeCompare(b.id))
    const seen = new Set<string>()
    for (const row of returnLines) {
      if (seen.has(row.id)) throw new Error("Duplicate return line in order projection")
      seen.add(row.id)
    }
    // Staff can record more units than the customer bought: a second return opened for units that are already back, or a
    // whole parcel received on one of two open returns. Medusa keeps such rows for good, so they never stop a refund;
    // at most the units of the order line count.
    const units = (value: unknown) => {
      const count = Number(value)
      if (!Number.isFinite(count) || count < 0) throw new Error("Return quantities could not be read")
      return count
    }
    // A return can ask for units that are already back on another one. What is still out is all they can wait for.
    const back = Math.max(returnLines.reduce((sum, row) => sum + units(row.received_quantity), 0), Number(item.detail?.return_received_quantity ?? 0))
    const outCents = lineCents - valueFor(Math.min(quantity, back))
    let received = 0
    for (const row of returnLines) {
      const requested = Math.min(quantity, units(row.quantity))
      const receipt = Math.min(units(row.received_quantity), quantity - received)
      // Round the total received value once, partitioning its cents by stable return-line ID.
      // A request's ceiling is stable when later requests arrive and bounds any rounded receipt or cash refund.
      // Keep historical refund links valid at their original unrounded ceiling.
      // Only received value uses the partitioned cents; overlap remains capped by receipt.
      const count = Math.max(requested, receipt)
      const originalCeiling = MathBN.mult(MathBN.div(MathBN.mult(value, count), quantity), 100).integerValue(2).toNumber()
      const valueCents = Math.max(valueFor(count, 2), originalCeiling)
      const receivedCents = valueFor(received + receipt) - valueFor(received)
      // A canceled return waits for nothing.
      const openCents = row.canceled ? 0 : receipt > requested ? valueFor(received + requested) - valueFor(received + receipt) : valueCents - receivedCents
      received += receipt
      observations.push({ id: row.id, itemId: item.id, valueCents, receivedCents, openCents, outCents })
    }
    const missing = Math.min(quantity, Number(item.detail?.return_received_quantity ?? 0)) - received
    if (missing > 0) {
      // Older aggregate-only observations still count as independent loss. They cannot be linked to a refund.
      const cents = valueFor(received + missing) - valueFor(received)
      observations.push({ id: `unattributed-return:${item.id ?? observations.length}`, valueCents: cents, receivedCents: cents })
    }
  }
  return observations
}

function exactAmount(value: unknown) {
  const raw = value && typeof value === "object" && "value" in (value as Record<string, unknown>) ? (value as { value: unknown }).value : value
  const amount = MathBN.convert((raw ?? 0) as number | string)
  return amount.isFinite() ? amount : MathBN.convert(0)
}

/**
 * Refund rows can hold exact sub-cent amounts. A collection's refunded cents are its exact row sum rounded once
 * (as Medusa's collection total), shared across the rows by largest remainder, ties by refund id, so the row cents
 * always add up to that total. Whole-cent rows keep their own cents.
 */
export function refundCentShares(rows: Array<{ id: string; amount: unknown }>): Map<string, number> {
  const exact = rows.map((row) => ({ id: row.id, hundredths: MathBN.mult(exactAmount(row.amount), 100) }))
  const total = toCents(MathBN.sum(...exact.map((row) => MathBN.div(row.hundredths, 100)), 0).toString())
  const floored = exact.map((row) => {
    const floor = row.hundredths.integerValue(3)
    return { id: row.id, cents: floor.toNumber(), remainder: MathBN.sub(row.hundredths, floor) }
  })
  let extra = total - floored.reduce((sum, row) => sum + row.cents, 0)
  if (extra < 0 || extra > floored.length) throw new Error("Refund amounts cannot be shared into cents")
  const order = [...floored].sort((a, b) => b.remainder.comparedTo(a.remainder) || a.id.localeCompare(b.id))
  const shares = new Map(floored.map((row) => [row.id, row.cents]))
  for (const row of order) {
    if (extra <= 0) break
    if (row.remainder.isZero()) break
    shares.set(row.id, row.cents + 1)
    extra -= 1
  }
  if (extra !== 0) throw new Error("Refund amounts cannot be shared into cents")
  return shares
}

/** Move a shared rounding cent into (or out of) a recorded allocation, keeping every part valid. */
export function shiftAllocation(allocation: RefundAllocation, delta: number): RefundAllocation {
  if (!delta) return allocation
  if (delta > 0) return { ...allocation, items_cents: allocation.items_cents + delta }
  let take = -delta
  const next = { ...allocation, return_links: allocation.return_links?.map((link) => ({ ...link })) }
  for (const key of ["items_cents", "shipping_cents", "tax_cents"] as const) {
    const cut = Math.min(take, next[key])
    next[key] -= cut
    take -= cut
  }
  if (take) throw new Error("Refund allocation cannot absorb its rounding cent")
  if (next.return_links) {
    let over = next.return_links.reduce((sum, link) => sum + link.amount_cents, 0) - next.items_cents
    for (let index = next.return_links.length - 1; over > 0 && index >= 0; index -= 1) {
      const cut = Math.min(over, next.return_links[index].amount_cents)
      next.return_links[index].amount_cents -= cut
      over -= cut
    }
    next.return_links = next.return_links.filter((link) => link.amount_cents > 0)
  }
  return next
}

/**
 * What the friend path judges as "owed": the larger of the cart's total frozen at checkout (it includes checkout
 * credit) and the order's current total with posted refund credit lines put back (it follows an edit or exchange).
 * Null means unsure: the caller must wait, never pay. Ordinary cash back and affiliate commission do not use this.
 */
export function friendOwedCents(order: RewardsOrder): number | null {
  if (order.cart?.total == null || order.total == null) return null
  const current = toCents(MathBN.sum(exactAmount(order.total), ...(order.credit_lines ?? [])
    .filter(line => line?.reference === "refund").map(line => exactAmount(line?.amount))).toString())
  return Math.max(toCents(order.cart.total), current)
}

/** Cash refunds carry both non-item allocation and explicit return overlap; no maximum-of-totals inference. */
export function orderMoney(order: RewardsOrder, options: { reverseOnFullCashRefund?: boolean; itemValueCents?: number } = {}) {
  const money = affiliateOrderMoney(order)
  const original = originalItemMoney(order)
  const itemSubtotalCents = original?.itemSubtotalCents ?? money.itemSubtotalCents
  const discount = original?.discountSubtotalCents ?? toCents(order.item_discount_total ?? order.discount_subtotal)
  const itemValue = options.itemValueCents ?? Math.max(0, itemSubtotalCents - discount)
  const shippingCents = shippingValueCentsOf(order)
  const taxCents = original ? original.taxCents + toCents(order.shipping_tax_total) : toCents(order.tax_total)
  const refunds: RewardRefund[] = []
  const unambiguous = order.status === "canceled" || (options.reverseOnFullCashRefund !== false && money.capturedCents > 0 && money.refundedCents >= money.capturedCents)
  const returns = unambiguous ? [] : rewardReturnsOf(order, itemValue)
  const items = (order.items ?? []).filter((item) => Number(item?.detail?.quantity ?? item?.quantity ?? 0) > 0)
  const allItemsReturned = items.length > 0 && items.every((item) => {
    const quantity = Number(item?.detail?.quantity ?? item?.quantity ?? 0)
    const received = (order.returns ?? []).flatMap((row) => row.items ?? [])
      .filter((row) => row.item_id === item?.id).reduce((sum, row) => sum + Number(row.received_quantity), 0)
    return Math.max(Number(item?.detail?.return_received_quantity ?? 0), received) >= quantity
  })
  if (unambiguous) {
    if (money.refundedCents) refunds.push({ id: "full-cash-reversal", amountCents: money.refundedCents })
  } else {
    for (const collection of order.payment_collections ?? []) {
      const rows = new Map<string, Refund>()
      for (const payment of collection?.payments ?? []) for (const refund of payment?.refunds ?? []) if (refund && !rows.has(refund.id)) rows.set(refund.id, refund)
      const shares = refundCentShares([...rows.values()].map((refund) => ({ id: refund.id, amount: refund.amount })))
      for (const refund of rows.values()) {
        const ownCents = toCents(refund.amount)
        const amountCents = shares.get(refund.id) ?? ownCents
        // The allocation is recorded in the row's own rounding; the shared cent goes to item money (or is taken back).
        refunds.push({ id: refund.id, amountCents, allocation: shiftAllocation(allocationFromRefund(refund, ownCents), amountCents - ownCents), booked: true })
      }
    }
    const totals = new Map(refunds.map((row) => [row.id, row.amountCents]))
    if ([...totals.values()].reduce((sum, cents) => sum + cents, 0) !== money.refundedCents) {
      throw new Error("Refund allocation is incomplete")
    }
  }
  remainingReward({ earnedCents: 0, itemValueCents: itemValue, shippingCents, taxCents,
    storeCreditCents: storeCreditCentsOf(order), capturedCents: money.capturedCents, canceled: order.status === "canceled",
    reverseOnFullCashRefund: options.reverseOnFullCashRefund, returns, refunds })
  const uniqueRefunds = [...new Map(refunds.map((row) => [row.id, row])).values()]
  const refundedNonItemCents = uniqueRefunds.reduce((sum, row) => sum + (row.allocation?.shipping_cents ?? 0) + (row.allocation?.tax_cents ?? 0), 0)
  return { ...money, itemSubtotalCents, nonItemCents: shippingCents + taxCents, shippingCents, taxCents,
    discountSubtotalCents: discount, returnedItemCents: returns.reduce((sum, row) => sum + row.receivedCents, 0), allItemsReturned, refundedNonItemCents, returns, refunds }
}
