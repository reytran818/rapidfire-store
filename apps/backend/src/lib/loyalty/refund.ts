import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { remainingReward, type RewardRefund } from "../../modules/loyalty/lib/earn"
import { toCents } from "../../modules/affiliate/lib/money"
import { allocationFromRefund, refundAllocation, REFUND_ALLOCATION_PREFIX, type RefundAllocation } from "../../modules/loyalty/lib/refund-allocation"
import { isLegacyOrder } from "../email/order-view"
import { loadRewardsOrder, orderMoney, paidBeforeRewards, rewardReturnsOf, shippingValueCentsOf, taxValueCentsOf, type RewardsOrder } from "./order-load"
import { loyaltyService, type Scope } from "./service"

export type AllocatedRefundInput = { payment_id: string; amount?: number; note?: string; refund_reason_id?: string; created_by?: string }

type PreparedRefundInput = AllocatedRefundInput & { metadata?: { rewards_allocation: RefundAllocation } }

/** Validate the allocation under the order lock before the core workflow moves money. */
export async function prepareAllocatedRefund(scope: Scope, orderId: string, input: AllocatedRefundInput): Promise<PreparedRefundInput> {
  const order = await loadRewardsOrder(scope, orderId)
  if (!order) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Order not found")
  const service = loyaltyService(scope)
  const [earning] = await service.listLoyaltyEarnings({ order_id: orderId }, { take: 1 })
  const settings = await service.getSettings()
  const explicit = input.note?.startsWith(REFUND_ALLOCATION_PREFIX)
  const excluded = paidBeforeRewards(order, settings.program_enabled_since) || !settings.program_enabled || !order.customer_id || order.customer?.has_account !== true
    || isLegacyOrder({ metadata: order.metadata ?? null, custom_display_id: order.custom_display_id ?? null } as never)
  if (!explicit && !earning && excluded) {
    // A capture can beat the first referral sweep. Include the invited account
    // until its candidate is pinned, then follow the order even after transfer.
    const [claim] = await service.friendTransaction(db => db.execute(`select 1 from friend_reward r
      join loyalty_account a on a.id = r.friend_id
      where r.state in ('joined','ordered','pending','earned') and
        (r.order_id = ? or (r.order_id is null and a.customer_id = ?)) limit 1`,
    [orderId, order.cart?.customer_id ?? order.customer_id ?? null]))
    if (!claim) return input
  }

  let amount = input.amount
  if (amount === undefined) {
    const query = scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({ entity: "payment", fields: ["amount"], filters: { id: input.payment_id } })
    amount = Number(data[0]?.amount)
  }
  const cents = toCents(amount)
  if (!Number.isSafeInteger(cents) || cents <= 0 || Math.abs(Number(amount) * 100 - cents) > 1e-7) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Refund amount must be positive whole cents")
  }
  const captured = (order.payment_collections ?? []).reduce((sum, collection) => sum + toCents(collection?.captured_amount), 0)
  const refunded = (order.payment_collections ?? []).reduce((sum, collection) => sum + toCents(collection?.refunded_amount), 0)
  // Full remaining cash and cancellations reverse all rewards, independently of allocation or recorded returns.
  const fullReversal = order.status === "canceled" || (captured > 0 && refunded + cents >= captured)
  if (!explicit && fullReversal) return { ...input, amount }
  try {
    const allocation = allocationFromRefund({ note: input.note }, cents)
    // A final cash reversal needs no historical attribution. Keep known budgets and validate the
    // supplied allocation, leaving historical gaps visible in the staff widget without inventing them.
    const refunds: RewardRefund[] = fullReversal ? [] : orderMoney(order).refunds
    if (fullReversal) for (const collection of order.payment_collections ?? []) for (const payment of collection?.payments ?? []) {
      for (const refund of payment?.refunds ?? []) {
        const amountCents = toCents(refund.amount)
        let known: RefundAllocation
        try { known = allocationFromRefund(refund, amountCents, true) } catch { continue }
        refunds.push({ id: refund.id, amountCents, allocation: { ...known, return_links: known.return_links ?? [] }, booked: true })
      }
    }
    validateOrderAllocations(order, [...refunds, { id: "proposed-refund", amountCents: cents, allocation }])
    const envelope = JSON.parse(String(input.note).slice(REFUND_ALLOCATION_PREFIX.length))
    if (envelope.note !== undefined && typeof envelope.note !== "string") throw new Error("Refund note must be text")
    return { ...input, amount, note: envelope.note || undefined, metadata: { rewards_allocation: allocation } }
  } catch (error) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, error instanceof Error ? error.message : "Invalid refund allocation")
  }
}

/** Fill a historical attribution gap once, without moving cash or changing the refund's original note or amount. */
export async function recordRefundAllocation(scope: Scope, orderId: string, paymentId: string, refundId: string, value: RefundAllocation) {
  const paymentService = scope.resolve<{
    retrievePayment(id: string, config: { relations: string[] }): Promise<{ refunds: Array<{ id: string; amount: unknown; note?: string | null; metadata?: Record<string, unknown> | null }> }>
    updateRefunds(data: { id: string; metadata: Record<string, unknown> }): Promise<unknown>
  }>(Modules.PAYMENT)
  const payment = await paymentService.retrievePayment(paymentId, { relations: ["refunds"] })
  const refund = payment.refunds.find((row) => row.id === refundId)
  if (!refund) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Refund not found on this payment")
  const allocation = refundAllocation(value, toCents(refund.amount))
  let existing: RefundAllocation | null = null
  try { existing = allocationFromRefund(refund, toCents(refund.amount), true) } catch { /* Historical refunds can lack allocation. */ }
  if (existing) {
    if (JSON.stringify(existing) === JSON.stringify(allocation)) return { recorded: false }
    if (existing.return_links !== undefined || existing.items_cents !== allocation.items_cents
      || existing.shipping_cents !== allocation.shipping_cents || existing.tax_cents !== allocation.tax_cents) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Refund allocation is already recorded; original totals and attribution are immutable")
    }
    // A v1 totals-only record may be completed once. Its original component totals never change.
  }
  const order = await loadRewardsOrder(scope, orderId)
  if (!order) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Order not found")
  const known: RewardRefund[] = [{ id: refundId, amountCents: toCents(refund.amount), allocation }]
  let found = false
  for (const collection of order.payment_collections ?? []) for (const otherPayment of collection?.payments ?? []) {
    for (const other of otherPayment?.refunds ?? []) {
      if (other.id === refundId) { found = true; continue }
      let allocated: RefundAllocation | null = null
      try { allocated = allocationFromRefund(other, toCents(other.amount), true) } catch { /* Other gaps are completed separately. */ }
      if (allocated) known.push({ id: other.id, amountCents: toCents(other.amount), allocation: { ...allocated, return_links: allocated.return_links ?? [] }, booked: true })
    }
  }
  if (!found) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Refund not found on this order")
  try { validateOrderAllocations(order, known) } catch (error) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, error instanceof Error ? error.message : "Invalid refund attribution")
  }
  await paymentService.updateRefunds({ id: refundId, metadata: {
    ...refund.metadata, rewards_allocation: allocation,
  } })
  return { recorded: true }
}

/** The same pure derivation validates budgets before cash moves or historical attribution is saved. */
function validateOrderAllocations(order: RewardsOrder, refunds: RewardRefund[]) {
  const returns = rewardReturnsOf(order)
  const itemValueCents = Math.max(0, toCents(order.item_subtotal) - toCents(order.item_discount_total ?? order.discount_subtotal))
  for (const refund of refunds) if (!refund.booked) for (const link of refund.allocation?.return_links ?? []) {
    if (!(order.returns ?? []).some((row) => (row.items ?? []).some((item) => item.id === link.return_item_id))) {
      throw new Error("Refund attribution must refer to a recorded return line on this order")
    }
  }
  remainingReward({ earnedCents: 0, itemValueCents, shippingCents: shippingValueCentsOf(order), taxCents: taxValueCentsOf(order),
    storeCreditCents: 0, capturedCents: Number.MAX_SAFE_INTEGER, returns, refunds })
}
