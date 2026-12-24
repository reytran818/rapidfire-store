import { withDataWriteLock } from "../data-requests/writer-guard"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { ILockingModule } from "@medusajs/framework/types"
import { isFullyCaptured } from "../../modules/affiliate/lib/commission"
import { bandCents, earnBasisCents, earnCents, earningTarget, tierFor } from "../../modules/loyalty/lib/earn"
import { isLegacyOrder } from "../email/order-view"
import { isUniqueViolation } from "../affiliate/errors"
import { loadRewardsOrder, orderMoney, paidBeforeRewards, storeCreditCentsOf, type RewardsOrder } from "./order-load"
import { ensureAccount, loggerOf, loyaltyService, type Scope } from "./service"

// Cash back (R1). One earning row per paid order, credited to the customer's store credit through the loyalty ledger.
//  - PAID means what it means for affiliates and forecasting: captured in full and not cancelled (Cash App only after
//    staff Mark paid, crypto after verification). Imported legacy orders and guest orders never earn.
//  - Idempotent: the earning row is unique per order and every ledger movement carries `earn:<order>:<n>`.
//  - Re-derived from the order each time (payment.captured, payment.refunded, order.canceled, the hourly job), so
//    a retried or out-of-order event cannot double-book. Refunds reverse in proportion to the item value returned;
//    what a customer already spent becomes a clawback that blocks redemption (never a negative balance).

const LOCK_SECONDS = 30

async function withLock<T>(scope: Scope, key: string, fn: () => Promise<T>): Promise<T> {
  let locking: ILockingModule | null = null
  try {
    locking = scope.resolve<ILockingModule>(Modules.LOCKING)
  } catch {
    locking = null
  }
  if (!locking) {
    return fn()
  }
  return withDataWriteLock(scope, () => locking!.execute(key, fn, { timeout: 10, expire: LOCK_SECONDS }))
}

export const orderRewardsLockKey = (orderId: string) => `loyalty-order:${orderId}`

export type EarnOutcome =
  | { outcome: "created"; earning_id: string }
  | { outcome: "updated"; earning_id: string; status: string }
  | { outcome: "unchanged"; earning_id: string; status: string }
  | { outcome: "skipped"; reason: string }

const isUnique = (error: unknown) => isUniqueViolation(error)

/** Brings one order's cash back in line with its payment, refunds and cancellation. Safe to call any number of times. */
export async function reconcileOrderRewards(scope: Scope, orderId: string, now = new Date()): Promise<EarnOutcome> {
  return withLock(scope, orderRewardsLockKey(orderId), () => reconcileOrderRewardsLocked(scope, orderId, now))
}

export async function reconcileOrderRewardsLocked(scope: Scope, orderId: string, now = new Date()): Promise<EarnOutcome> {
  const service = loyaltyService(scope)
  const order = await loadRewardsOrder(scope, orderId)
  if (!order) {
    return { outcome: "skipped", reason: "order_not_found" }
  }
  const settings = await service.getSettings()
  let [row] = await service.listLoyaltyEarnings({ order_id: orderId }, { take: 1 })
  if (!row) {
    if (!settings.program_enabled) return { outcome: "skipped", reason: "program_off" }
    if (isLegacyOrder({ metadata: order.metadata ?? null, custom_display_id: order.custom_display_id ?? null } as never)) return { outcome: "skipped", reason: "legacy_order" }
    if (!order.customer_id || order.customer?.has_account !== true) return { outcome: "skipped", reason: "guest_order" }
    if (order.status === "canceled") return { outcome: "skipped", reason: "order_canceled" }
    if (paidBeforeRewards(order, settings.program_enabled_since)) return { outcome: "skipped", reason: "paid_before_programme" }
  }
  // An ineligible customer reverses everything, so partial cash allocation cannot affect the target.
  const ineligibleCustomer = order.customer?.has_account !== true
  const money = orderMoney(ineligibleCustomer ? { ...order, status: "canceled" } : order)
  const credit = storeCreditCentsOf(order)
  let wasCreated = false

  if (!row) {
    const created = await createEarning(scope, order, settings, credit, money)
    if ("reason" in created) {
      return created
    }
    row = created.row
    wasCreated = created.created
    if (created.created) {
      loggerOf(scope).info(`[rewards] earning ${row.id} for order ${orderId}: ${row.earned_cents} cents (${row.status})`)
    }
  }

  const canceled = order.status === "canceled"
  const originalItemValue = row.basis_cents + credit
  const target = earningTarget({
    earnedCents: row.earned_cents,

    itemValueCents: originalItemValue,
    canceled: canceled || ineligibleCustomer,
    orderTotalCents: money.totalCents,
    capturedCents: money.capturedCents,
    shippingCents: money.shippingCents,
    taxCents: money.taxCents,
    storeCreditCents: credit,
    returns: money.returns,
    refunds: money.refunds,
    lastCapturedAt: money.lastCapturedAt,
    holdDays: 0,
  })
  const releaseAt = row.release_at ? new Date(row.release_at) : null
  const released = !!releaseAt && now.getTime() >= releaseAt.getTime() && !canceled
  const reversedFully = row.earned_cents > 0 && target.targetNetCents === 0 && (canceled || ineligibleCustomer || target.refundedRatio >= 1)

  const result = await service.settleEarning({ earning_id: row.id, target_cents: target.targetNetCents, released, reversed: reversedFully })
  return wasCreated
    ? { outcome: "created", earning_id: row.id }
    : { outcome: result.changed ? "updated" : "unchanged", earning_id: row.id, status: result.status }
}

type EarningRow = Awaited<ReturnType<ReturnType<typeof loyaltyService>["listLoyaltyEarnings"]>>[number]

async function createEarning(
  scope: Scope,
  order: RewardsOrder,
  settings: Awaited<ReturnType<ReturnType<typeof loyaltyService>["getSettings"]>>,
  credit: number,
  money: ReturnType<typeof orderMoney>
): Promise<{ row: EarningRow; created: boolean } | { outcome: "skipped"; reason: string }> {
  const service = loyaltyService(scope)
  if (!order.customer_id) return { outcome: "skipped", reason: "guest_order" }
  if (!isFullyCaptured(money.totalCents, money.capturedCents)) {
    return { outcome: "skipped", reason: "not_paid" }
  }
  const since = settings.program_enabled_since ? new Date(settings.program_enabled_since) : null
  if (since && money.lastCapturedAt && money.lastCapturedAt.getTime() < since.getTime()) {
    // Paid before the programme was switched on: no retroactive credit.
    return { outcome: "skipped", reason: "paid_before_programme" }
  }
  const basis = earnBasisCents({
    itemSubtotalCents: money.itemSubtotalCents,
    discountSubtotalCents: Math.max(0, money.discountSubtotalCents),
    storeCreditCents: credit,
  })
  const tier = tierFor(settings.earn_tiers, bandCents(money.itemSubtotalCents, money.discountSubtotalCents))
  const earned = earnCents(basis, tier.rate_percent, settings.earn_multiplier_percent)
  if (earned <= 0) {
    return { outcome: "skipped", reason: "nothing_to_earn" }
  }
  const account = await ensureAccount(scope, order.customer_id)
  const paidAt = money.lastCapturedAt ?? new Date()
  try {
    const row = await service.createLoyaltyEarnings({
      account_id: account.id,
      customer_id: order.customer_id,
      order_id: order.id,
      order_display_id: order.display_id !== null && order.display_id !== undefined ? String(order.display_id) : null,
      basis_cents: basis,
      rate_percent: Math.round(((tier.rate_percent * settings.earn_multiplier_percent) / 100) * 1000) / 1000,
      earned_cents: earned,
      target_cents: earned,
      applied_cents: 0,
      seq: 0,
      status: "pending",
      paid_at: paidAt,
      release_at: new Date(paidAt.getTime() + settings.hold_days * 86_400_000),
    })
    return { row, created: true }
  } catch (error) {
    if (isUnique(error)) {
      const [again] = await service.listLoyaltyEarnings({ order_id: order.id }, { take: 1 })
      if (again) {
        return { row: again, created: false }
      }
    }
    throw error
  }
}

/** payment.captured / payment.refunded carry the payment id: find its order. */
export async function orderIdOfPayment(scope: Scope, paymentId: string): Promise<string | null> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{ data: unknown[] }>
  }
  const { data } = await query.graph({ entity: "payment", fields: ["id", "payment_collection.order.id"], filters: { id: paymentId } })
  return (data[0] as { payment_collection?: { order?: { id?: string } | null } | null } | undefined)?.payment_collection?.order?.id ?? null
}

/**
 * Hourly: (1) captures since activation whose orders never got an earning (a missed event), (2) every pending earning
 * (the hold may have ended), (3) available earnings from the last 90 days (a late refund or cancellation).
 * Idempotent; a pass that changes nothing writes nothing.
 */
export async function reconcileRewardsBatch(
  scope: Scope,
  now = new Date()
): Promise<{ checked: number; changed: number; errors: number; created: number }> {
  const service = loyaltyService(scope)
  const settings = await service.getSettings()
  const ids = new Set<string>()

  const since = new Date(now.getTime() - 90 * 86_400_000)
  for (const filters of [{ status: "pending" }, { status: "available", created_at: { $gte: since } as never }]) {
    for (let skip = 0; ; skip += 500) {
      const rows = await service.listLoyaltyEarnings(filters, { take: 500, skip, order: { id: "ASC" } })
      for (const row of rows) ids.add(row.order_id)
      if (rows.length < 500) break
    }
  }

  let created = 0
  if (settings.program_enabled) {
    // Capture time defines eligibility, including orders placed before activation. Reconciliation still
    // excludes imports, guests and payments made before activation.
    const query = scope.resolve(ContainerRegistrationKeys.QUERY) as {
      graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown>; pagination?: Record<string, unknown> }) => Promise<{ data: Array<{ payment?: { payment_collection?: { order?: { id: string } | null } | null } | null }> }>
    }
    const from = settings.program_enabled_since ? new Date(settings.program_enabled_since) : new Date(now.getTime() - 14 * 86_400_000)
    for (let skip = 0; ; skip += 500) {
      const { data: captures } = await query.graph({
        entity: "capture",
        fields: ["id", "payment.payment_collection.order.id"],
        filters: { created_at: { $gte: new Date(Math.min(from.getTime(), now.getTime())), $lte: now } },
        pagination: { take: 500, skip, order: { id: "ASC" } },
      })
      if (!captures.length) break
      const orderIds = [...new Set(captures.flatMap((row) => row.payment?.payment_collection?.order?.id ? [row.payment.payment_collection.order.id] : []))]
      const known = new Set(
        (await service.listLoyaltyEarnings({ order_id: orderIds }, { take: 500 })).map((r) => r.order_id)
      )
      for (const id of orderIds) if (!known.has(id)) ids.add(id)
      if (captures.length < 500) break
    }
  }

  let changed = 0
  let errors = 0
  for (const id of ids) {
    try {
      const result = await reconcileOrderRewards(scope, id, now)
      if (result.outcome === "created") {
        created += 1
      }
      if (result.outcome === "updated" || result.outcome === "created") {
        changed += 1
      }
    } catch (error) {
      errors += 1
      loggerOf(scope).error(`[rewards] reconcile of order ${id} failed: ${(error as Error).message}`)
    }
  }
  return { checked: ids.size, changed, errors, created }
}
