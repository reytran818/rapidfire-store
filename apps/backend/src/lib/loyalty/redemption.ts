import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { isLegacyOrder } from "../email/order-view"
import { loadRewardsOrder, storeCreditLineOf } from "./order-load"
import { creditPaymentCommitted, loadCartForCredit } from "./cart-money"
import { findAccount, loggerOf, loyaltyService, type Scope } from "./service"

// Turning the cart's reservation into a ledger debit (order.placed) and giving it back (order.canceled).
// Both are idempotent through the ledger keys `redeem:<order>` and `restore:<order>`, run under the account's
// advisory lock inside the loyalty module, and are repeated by the hourly job if an event was lost.

export type RedemptionOutcome =
  | { outcome: "consumed"; debited_cents: number; shortfall_cents: number }
  | { outcome: "unchanged" }
  | { outcome: "skipped"; reason: string }

/** The order carries store credit: debit it (once) and mark the cart's hold consumed. */
export async function consumeRedemptionForOrder(scope: Scope, orderId: string): Promise<RedemptionOutcome> {
  const order = await loadRewardsOrder(scope, orderId)
  if (!order) {
    return { outcome: "skipped", reason: "order_not_found" }
  }
  const line = storeCreditLineOf(order)
  if (!line || line.cents <= 0) {
    return { outcome: "skipped", reason: "no_store_credit" }
  }
  if (isLegacyOrder({ metadata: order.metadata ?? null, custom_display_id: order.custom_display_id ?? null } as never) || !order.customer_id) {
    return { outcome: "skipped", reason: "not_eligible" }
  }
  const account = await findAccount(scope, order.customer_id)
  if (!account) {
    return { outcome: "skipped", reason: "no_account" }
  }
  const result = await loyaltyService(scope).consumeHold({
    account_id: account.id,
    cart_id: order.cart?.id ?? null,
    order_id: order.id,
    amount_cents: line.cents,
    order_display_id: order.display_id !== null && order.display_id !== undefined ? String(order.display_id) : null,
  })
  if (result.shortfall_cents > 0) {
    loggerOf(scope).warn(
      `[rewards] order ${orderId}: balance was ${result.shortfall_cents} cents short at placement; recorded as a clawback`
    )
  }
  return result.duplicate
    ? { outcome: "unchanged" }
    : { outcome: "consumed", debited_cents: result.debited_cents, shortfall_cents: result.shortfall_cents }
}

/** A cancelled order gives back the credit it redeemed (idempotent). */
export async function restoreRedemptionForOrder(scope: Scope, orderId: string): Promise<{ restored_cents: number } | null> {
  const result = await loyaltyService(scope).restoreRedemption(orderId)
  if (result && !result.duplicate) {
    loggerOf(scope).info(`[rewards] order ${orderId} cancelled: ${result.restored_cents} cents of store credit returned`)
  }
  return result ? { restored_cents: result.restored_cents } : null
}

const STALE_HOLD_HOURS = 24

/**
 * Hourly: active holds whose cart became an order are consumed (the order.placed event was lost); holds on carts
 * that never completed and have not been touched for 24 hours are released so credit is not locked for nothing;
 * cancelled orders that redeemed credit get it back.
 */
export async function settleHolds(scope: Scope, now = new Date()): Promise<{ consumed: number; released: number; restored: number }> {
  const service = loyaltyService(scope)
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{ data: Array<Record<string, unknown>> }>
  }
  let consumed = 0
  let released = 0
  let restored = 0

  // Collect before mutating statuses, so offset pagination cannot skip rows we just consumed or expired.
  const holds: Awaited<ReturnType<typeof service.listLoyaltyHolds>> = []
  for (let skip = 0; ; skip += 500) {
    const rows = await service.listLoyaltyHolds({ status: "active" }, { take: 500, skip, order: { id: "ASC" } })
    holds.push(...rows)
    if (rows.length < 500) break
  }
  if (holds.length) {
    const { data: links } = await query.graph({
      entity: "order_cart",
      fields: ["order_id", "cart_id"],
      filters: { cart_id: holds.map((h) => h.cart_id) },
    })
    const orderOfCart = new Map(links.map((l) => [String(l.cart_id), String(l.order_id)]))
    for (const hold of holds) {
      const orderId = orderOfCart.get(hold.cart_id)
      try {
        if (orderId) {
          const result = await consumeRedemptionForOrder(scope, orderId)
          if (result.outcome === "consumed") consumed += 1
        } else if (now.getTime() - new Date(hold.updated_at as unknown as string).getTime() > STALE_HOLD_HOURS * 3_600_000) {
          const cutoff = new Date(now.getTime() - STALE_HOLD_HOURS * 3_600_000)
          if (await service.expireHold({ id: hold.id, account_id: hold.account_id, updated_at: hold.updated_at, cutoff }, async () => {
            // This read happens under the account lock, after the hold snapshot has been checked again.
            const { data: freshLinks } = await query.graph({ entity: "order_cart", fields: ["order_id"], filters: { cart_id: hold.cart_id } })
            if (freshLinks.length) return false
            const cart = await loadCartForCredit(scope, hold.cart_id)
            return !cart?.completed_at && (!cart || !creditPaymentCommitted(cart))
          })) released += 1
        }
      } catch (error) {
        loggerOf(scope).error(`[rewards] settling hold ${hold.id} failed: ${(error as Error).message}`)
      }
    }
  }

  // Cancelled orders that redeemed credit and have not had it returned.
  for (let skip = 0; ; skip += 500) {
    const redeemed = await service.listLoyaltyLedgerEntries({ reason: "redeemed" }, { take: 500, skip, order: { id: "ASC" } })
    const orderIds = redeemed
      .map((e) => (e.metadata as { order_id?: string } | null)?.order_id)
      .filter((id): id is string => !!id)
    if (orderIds.length) {
      const { data: orders } = await query.graph({ entity: "order", fields: ["id", "status"], filters: { id: orderIds, status: "canceled" } })
      for (const o of orders) {
        try {
          const r = await service.restoreRedemption(String(o.id))
          if (r && !r.duplicate) restored += 1
        } catch (error) {
          loggerOf(scope).error(`[rewards] restoring credit for order ${String(o.id)} failed: ${(error as Error).message}`)
        }
      }
    }
    if (redeemed.length < 500) break
  }
  return { consumed, released, restored }
}
