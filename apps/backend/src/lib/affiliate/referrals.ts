import { withDataWriteLock } from "../data-requests/writer-guard"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import type { ILockingModule } from "@medusajs/framework/types"
import { attributionStillValid, codeUsable, isSelfReferral } from "../../modules/affiliate/lib/attribution"
import { basisCents, commissionCents, reconcile } from "../../modules/affiliate/lib/commission"
import { fromCents, toCents } from "../../modules/affiliate/lib/money"
import { isLegacyOrder } from "../email/order-view"
import { isUniqueViolation } from "./errors"
import { loadAffiliateOrder, orderMoney } from "./order-load"
import { loadRewardsOrder, orderMoney as allocatedOrderMoney, storeCreditCentsOf } from "../loyalty/order-load"
import { affiliateService, withAffiliateTransaction, type Scope } from "./service"

type Logger = { info(m: string): void; warn(m: string): void; error(m: string): void }

function loggerOf(scope: Scope): Logger {
  try {
    return scope.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  } catch {
    return console
  }
}

export type CreateOutcome =
  | { outcome: "created"; referral_id: string }
  | { outcome: "exists"; referral_id: string }
  | { outcome: "skipped"; reason: string }

async function customerEmail(scope: Scope, customerId: string | null | undefined): Promise<string | null> {
  if (!customerId) {
    return null
  }
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{ data: Array<{ email?: string | null }> }>
  }
  const { data } = await query.graph({ entity: "customer", fields: ["email"], filters: { id: customerId } })
  return data[0]?.email ?? null
}

/**
 * order.placed: turns the cart's server-side attribution into a referral.
 * Idempotent (unique per order). Imported legacy orders and carts with no
 * attribution create nothing. A self-referral (same customer, or the same
 * normalised email as the affiliate's contact or linked account) is recorded
 * as `rejected` so staff can see it was refused, and earns nothing.
 */
export async function createReferralForOrder(scope: Scope, orderId: string): Promise<CreateOutcome> {
  const service = affiliateService(scope)
  const [existing] = await service.listAffiliateReferrals({ order_id: orderId }, { take: 1 })
  if (existing) {
    return { outcome: "exists", referral_id: existing.id }
  }
  const order = await loadAffiliateOrder(scope, orderId)
  if (!order) {
    return { outcome: "skipped", reason: "order_not_found" }
  }
  if (isLegacyOrder({ metadata: order.metadata ?? null, custom_display_id: order.custom_display_id ?? null } as never)) {
    return { outcome: "skipped", reason: "legacy_order" }
  }
  if (order.status === "canceled") {
    return { outcome: "skipped", reason: "order_canceled" }
  }
  const cartId = order.cart?.id
  if (!cartId) {
    return { outcome: "skipped", reason: "no_cart" }
  }
  const [attribution] = await service.listAffiliateCartAttributions({ cart_id: cartId }, { take: 1 })
  if (!attribution) {
    return { outcome: "skipped", reason: "no_attribution" }
  }
  const settings = await service.getSettings()
  const placedAt = new Date(order.created_at)
  if (!attributionStillValid({ last_seen_at: new Date(attribution.last_seen_at) }, placedAt, settings.attribution_window_days)) {
    return { outcome: "skipped", reason: "outside_window" }
  }
  const [code] = await service.listAffiliateCodes({ id: attribution.code_id }, { take: 1 })
  const [affiliate] = code ? await service.listAffiliates({ id: code.affiliate_id }, { take: 1 }) : []
  if (!code || !affiliate) {
    return { outcome: "skipped", reason: "code_missing" }
  }
  if (!codeUsable({ active: code.active, affiliate_status: affiliate.status, program_enabled: settings.program_enabled })) {
    return { outcome: "skipped", reason: "code_not_active" }
  }

  const money = orderMoney(order)
  const rate = affiliate.commission_rate_percent ?? settings.default_rate_percent
  const basis = basisCents(money.itemSubtotalCents, money.discountSubtotalCents)
  const accrued = commissionCents(basis, rate)
  const self = isSelfReferral({
    orderCustomerId: order.customer_id,
    orderEmail: order.email,
    affiliateCustomerId: affiliate.customer_id,
    affiliateEmail: affiliate.email,
    affiliateCustomerEmail: await customerEmail(scope, affiliate.customer_id),
  })
  const rejectedReason = self ? "self_referral" : accrued === 0 ? "no_commission_basis" : null

  try {
    const referral = await service.createAffiliateReferrals({
      affiliate_id: affiliate.id,
      code_id: code.id,
      code_key: code.code_key,
      order_id: order.id,
      cart_id: cartId,
      order_display_id: order.display_id !== null && order.display_id !== undefined ? String(order.display_id) : null,
      currency_code: order.currency_code,
      status: rejectedReason ? "rejected" : "pending",
      reason: rejectedReason,
      basis_amount: fromCents(basis),
      rate_percent: rate,
      accrued_amount: rejectedReason ? 0 : fromCents(accrued),
      commission_amount: 0,
      ordered_at: placedAt,
    })
    loggerOf(scope).info(`[affiliate] referral ${referral.id} for order ${order.id}: ${rejectedReason ?? "pending"}`)
    if (!rejectedReason) {
      await reconcileReferral(scope, referral.id)
    }
    return { outcome: "created", referral_id: referral.id }
  } catch (error) {
    if (isUniqueViolation(error)) {
      const [again] = await service.listAffiliateReferrals({ order_id: orderId }, { take: 1 })
      if (again) {
        return { outcome: "exists", referral_id: again.id }
      }
    }
    throw error
  }
}

export type ReconcileOutcome = {
  referral_id: string
  status: string
  commission: number
  changed: boolean
}

const LOCK_SECONDS = 30

export async function withLock<T>(scope: Scope, key: string, fn: () => Promise<T>): Promise<T> {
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

/**
 * Brings one referral in line with its order: cancellation, refunds, payment
 * and the hold period. Safe to call any number of times (events retry, the
 * hourly job runs it again): it computes the target from the order and writes
 * only the difference, as an append-only ledger row.
 */
export async function reconcileReferral(scope: Scope, referralId: string, now = new Date()): Promise<ReconcileOutcome | null> {
  return withLock(scope, referralLockKey(referralId), async () => {
    const [row] = await affiliateService(scope).listAffiliateReferrals({ id: referralId }, { take: 1 })
    return row ? withAffiliateTransaction(scope, row.affiliate_id, (transactionScope) => reconcileReferralLocked(transactionScope, referralId, now)) : null
  })
}

export const referralLockKey = (referralId: string) => `affiliate-referral:${referralId}`

/** The caller must hold the affiliate financial transaction and pass its transaction-bound scope. */
export async function reconcileReferralLocked(scope: Scope, referralId: string, now = new Date()): Promise<ReconcileOutcome | null> {
  {
    const service = affiliateService(scope)
    const [referral] = await service.listAffiliateReferrals({ id: referralId }, { take: 1 })
    if (!referral) {
      return null
    }
    if (referral.status === "rejected") {
      return { referral_id: referral.id, status: "rejected", commission: 0, changed: false }
    }
    const order = await loadRewardsOrder(scope, referral.order_id)
    if (!order) {
      return null
    }
    const settings = await service.getSettings()
    // Cash refunds leave redeemed credit on the order; commission still includes that item share.
    const reverseOnFullCashRefund = storeCreditCentsOf(order) === 0
    const money = allocatedOrderMoney(order, { reverseOnFullCashRefund, itemValueCents: toCents(referral.basis_amount) })
    const accrued = toCents(referral.accrued_amount)
    const result = reconcile({
      accruedCents: accrued,
      canceled: order.status === "canceled",
      allItemsReturned: money.allItemsReturned,
      orderTotalCents: money.totalCents,
      capturedCents: money.capturedCents,
      basisCents: toCents(referral.basis_amount),
      shippingCents: money.shippingCents,
      taxCents: money.taxCents,
      returns: money.returns,
      refunds: money.refunds,
      reverseOnFullCashRefund,
      lastCapturedAt: money.lastCapturedAt,
      holdDays: settings.hold_days,
      now,
      // A referral with a payout is paid, whatever a stale read said: a refund reconcile never moves it to reversed
      // (the reduction becomes a clawback instead).
      currentStatus: (referral.payout_id ? "paid" : referral.status) as never,
    })

    // Ledger: accrual first, then one adjustment for whatever differs from the target.
    const entries = await service.listAffiliateLedgerEntries({ referral_id: referral.id }, { take: 1000 })
    let ledger = entries.reduce((sum, e) => sum + toCents(e.amount), 0)
    let count = entries.length
    let changed = false
    if (!entries.some((e) => e.kind === "accrual")) {
      try {
        await service.createAffiliateLedgerEntries({
          affiliate_id: referral.affiliate_id,
          referral_id: referral.id,
          kind: "accrual",
          amount: fromCents(accrued),
          currency_code: referral.currency_code,
          reason: "accrual",
          idempotency_key: `accrual:${referral.id}`,
        })
        ledger += accrued
        count += 1
        changed = true
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error
        }
        return { referral_id: referral.id, status: referral.status, commission: toCents(referral.commission_amount) / 100, changed: false }
      }
    }
    if (ledger !== result.commissionCents) {
      const delta = result.commissionCents - ledger
      const reason =
        order.status === "canceled"
          ? "cancellation"
          : result.refundedRatio > 0
            ? "refund"
            : "recalculated"
      try {
        await service.createAffiliateLedgerEntries({
          affiliate_id: referral.affiliate_id,
          referral_id: referral.id,
          kind: "adjustment",
          amount: fromCents(delta),
          currency_code: referral.currency_code,
          reason,
          idempotency_key: `adjustment:${referral.id}:${count}`,
        })
        changed = true
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error
        }
        // A concurrent reconcile wrote this movement; the next run re-checks.
        return { referral_id: referral.id, status: referral.status, commission: toCents(referral.commission_amount) / 100, changed: false }
      }
    }

    const patch: Record<string, unknown> = {}
    if (toCents(referral.commission_amount) !== result.commissionCents) {
      patch.commission_amount = fromCents(result.commissionCents)
    }
    if (referral.status !== result.status) {
      patch.status = result.status
      if (result.status === "approved") {
        patch.approved_at = now
      }
    }
    if (Math.abs((referral.refunded_ratio ?? 0) - result.refundedRatio) > 1e-9) {
      patch.refunded_ratio = result.refundedRatio
    }
    const paidAt = money.lastCapturedAt
    if ((paidAt?.getTime() ?? null) !== (referral.paid_at ? new Date(referral.paid_at).getTime() : null)) {
      patch.paid_at = paidAt
    }
    const eligible = result.eligibleAt
    if ((eligible?.getTime() ?? null) !== (referral.eligible_at ? new Date(referral.eligible_at).getTime() : null)) {
      patch.eligible_at = eligible
    }
    if (Object.keys(patch).length) {
      await service.updateAffiliateReferrals({ id: referral.id, ...patch })
      changed = true
    }
    return { referral_id: referral.id, status: result.status, commission: result.commissionCents / 100, changed }
  }
}

/** Reconcile the referral of an order, if it has one. Used by the payment and order event subscribers. */
export async function reconcileOrder(scope: Scope, orderId: string): Promise<ReconcileOutcome | null> {
  const service = affiliateService(scope)
  const [referral] = await service.listAffiliateReferrals({ order_id: orderId }, { take: 1 })
  return referral ? reconcileReferral(scope, referral.id) : null
}

/** The hourly job: every referral that can still move (pending, approved, and recently paid out, which a refund can still reduce). */
export async function reconcileOpenReferrals(scope: Scope, now = new Date()): Promise<{ checked: number; changed: number; errors: number }> {
  const service = affiliateService(scope)
  const logger = loggerOf(scope)
  let checked = 0
  let changed = 0
  let errors = 0
  const since = new Date(now.getTime() - 180 * 86_400_000)
  const ids: string[] = []
  for (const filters of [{ status: "pending" }, { status: "approved" }, { status: "paid", ordered_at: { $gte: since } }]) {
    for (let skip = 0; ; skip += 200) {
      const rows = await service.listAffiliateReferrals(filters, { take: 200, skip, order: { created_at: "ASC" }, select: ["id"] })
      ids.push(...rows.map((r) => r.id))
      if (rows.length < 200) {
        break
      }
    }
  }
  for (const id of ids) {
    checked += 1
    try {
      const out = await reconcileReferral(scope, id, now)
      if (out?.changed) {
        changed += 1
      }
    } catch (error) {
      errors += 1
      logger.error(`[affiliate] reconcile failed for ${id}: ${(error as Error).message}`)
    }
  }
  return { checked, changed, errors }
}

/**
 * Referrals the order.placed handler missed (it failed, or the process died): attributions whose cart was
 * completed into an order that has no referral. createReferralForOrder is idempotent (unique per order), so this is
 * safe to run every hour. Clicks can predate placement by the attribution window, plus the recovery period.
 */
export async function recoverMissingReferrals(scope: Scope, now = new Date(), days = 14): Promise<{ checked: number; recovered: number }> {
  const service = affiliateService(scope)
  const settings = await service.getSettings()
  const since = new Date(now.getTime() - (settings.attribution_window_days + days) * 86_400_000)
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{ data: Array<{ order_id: string }> }>
  }
  let checked = 0
  let recovered = 0
  for (let skip = 0; ; skip += 1000) {
    const attributions = await service.listAffiliateCartAttributions(
      { last_seen_at: { $gte: since } },
      { take: 1000, skip, order: { id: "ASC" } }
    )
    if (!attributions.length) break
    const cartIds = attributions.map((a) => a.cart_id)
    const have = new Set((await service.listAffiliateReferrals({ cart_id: cartIds }, { take: 1000 })).map((r) => r.cart_id))
    const missing = cartIds.filter((id) => !have.has(id))
    if (missing.length) {
      const { data } = await query.graph({ entity: "order_cart", fields: ["order_id", "cart_id"], filters: { cart_id: missing } })
      checked += data.length
      for (const link of data) {
        const out = await createReferralForOrder(scope, link.order_id)
        if (out.outcome === "created") recovered += 1
      }
    }
    if (attributions.length < 1000) break
  }
  return { checked, recovered }
}

/**
 * Staff withhold a pending or approved referral (fraud, a broken rule): the commission is reversed with an appended
 * ledger adjustment and the referral becomes `rejected` with the reason. A referral already paid out cannot be
 * withheld here (it would need a clawback by hand).
 */
export async function withholdReferral(scope: Scope, referralId: string, reason: string, actor: string | null) {
  const [owner] = await affiliateService(scope).listAffiliateReferrals({ id: referralId }, { take: 1 })
  if (!owner) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Referral not found")
  return withAffiliateTransaction(scope, owner.affiliate_id, async (scope) => {
    const service = affiliateService(scope)
    const [referral] = await service.listAffiliateReferrals({ id: referralId }, { take: 1 })
    if (!referral) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "Referral not found")
    }
    if (referral.status === "rejected") {
      return referral
    }
    if (referral.status === "paid" || referral.payout_id) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This commission was already paid out and cannot be withheld")
    }
    const entries = await service.listAffiliateLedgerEntries({ referral_id: referral.id }, { take: 1000 })
    const sum = entries.reduce((total, e) => total + toCents(e.amount), 0)
    if (sum !== 0) {
      await service.createAffiliateLedgerEntries({
        affiliate_id: referral.affiliate_id,
        referral_id: referral.id,
        kind: "adjustment",
        amount: fromCents(-sum),
        currency_code: referral.currency_code,
        reason: `Withheld by staff: ${reason}`,
        created_by: actor,
        idempotency_key: `withhold:${referral.id}`,
      })
    }
    return service.updateAffiliateReferrals({
      id: referral.id,
      status: "rejected",
      reason: `withheld: ${reason}`.slice(0, 300),
      commission_amount: 0,
    })
  })
}
