import type { ILockingModule } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { isSelfReferral, mergeAttribution } from "../../modules/affiliate/lib/attribution"
import { findUsableCode, type UsableCode } from "./codes"
import { affiliateService, type Scope } from "./service"
import { isUniqueViolation } from "./errors"

export type CartAttributionResult =
  | { ok: true; code: UsableCode; action: string }
  | { ok: false; reason: "invalid_code" | "cart_not_found" | "cart_completed" | "outside_window" | "self_referral" | "disabled" }

/**
 * Records, server-side, which referral code a cart carries (table
 * affiliate_cart_attribution; never cart metadata, which the buyer can edit).
 * The last click wins. `clickedAt` comes from the visitor's cookie: it can only
 * move a click earlier or later inside the attribution window, and a time in
 * the future is clamped to now.
 */
export async function recordCartAttribution(
  scope: Scope,
  input: { cartId: string; code: unknown; clickedAt?: Date | null; source: "link" | "checkout"; now?: Date }
): Promise<CartAttributionResult> {
  const now = input.now ?? new Date()
  const service = affiliateService(scope)
  const settings = await service.getSettings()
  if (!settings.program_enabled) {
    return { ok: false, reason: "disabled" }
  }
  if (input.source === "checkout" && !settings.allow_checkout_code) {
    return { ok: false, reason: "disabled" }
  }
  const code = await findUsableCode(service, input.code)
  if (!code) {
    return { ok: false, reason: "invalid_code" }
  }

  const locking = scope.resolve<ILockingModule>(Modules.LOCKING)
  // Use the native completion key: a completed cart must never accept a later attribution.
  return locking.execute(input.cartId, async (): Promise<CartAttributionResult> => {
    const query = scope.resolve(ContainerRegistrationKeys.QUERY) as {
      graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{
        data: Array<{ id: string; completed_at?: unknown; customer_id?: string | null; email?: string | null }>
      }>
    }
    const { data } = await query.graph({
      entity: "cart",
      fields: ["id", "completed_at", "customer_id", "email"],
      filters: { id: input.cartId },
    })
    const cart = data[0]
    if (!cart) {
      return { ok: false, reason: "cart_not_found" }
    }
    if (cart.completed_at) {
      return { ok: false, reason: "cart_completed" }
    }

    // Early refusal when the cart already belongs to the affiliate. The order is checked again at placement.
    const [affiliate] = await service.listAffiliates({ id: code.affiliate_id }, { take: 1 })
    if (
      affiliate &&
      isSelfReferral({
        orderCustomerId: cart.customer_id,
        orderEmail: cart.email,
        affiliateCustomerId: affiliate.customer_id,
        affiliateEmail: affiliate.email,
      })
    ) {
      return { ok: false, reason: "self_referral" }
    }

    const clickedAt = input.source === "checkout" ? now : (input.clickedAt ?? now)
    let [stored] = await service.listAffiliateCartAttributions({ cart_id: input.cartId }, { take: 1 })
    const mergeStored = () => mergeAttribution({
      existing: stored
        ? {
            code_key: stored.code_key,
            first_seen_at: new Date(stored.first_seen_at),
            last_seen_at: new Date(stored.last_seen_at),
          }
        : null,
      incomingKey: code.code_key,
      clickedAt,
      now,
      windowDays: settings.attribution_window_days,
    })
    let merge = mergeStored()
    if (merge.action === "ignore") {
      return { ok: false, reason: "outside_window" }
    }
    if (merge.action === "insert") {
      try {
        stored = await service.createAffiliateCartAttributions({
          cart_id: input.cartId,
          code_id: code.code_id,
          code_key: code.code_key,
          source: input.source,
          first_seen_at: merge.row.first_seen_at,
          last_seen_at: merge.row.last_seen_at,
        })
      } catch (error) {
        if (!isUniqueViolation(error)) throw error
        // A competing insert must obey the same last-click rules, even on this request.
        const [again] = await service.listAffiliateCartAttributions({ cart_id: input.cartId }, { take: 1 })
        stored = again
        if (!stored) {
          throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Could not record the referral")
        }
        merge = mergeStored()
        if (merge.action === "ignore") {
          return { ok: false, reason: "outside_window" }
        }
      }
    }
    if (merge.action === "update") {
      stored = await service.updateAffiliateCartAttributions({
        id: stored.id,
        code_id: code.code_id,
        code_key: code.code_key,
        source: input.source,
        first_seen_at: merge.row.first_seen_at,
        last_seen_at: merge.row.last_seen_at,
      })
    }
    // Promotions follow the persisted winner on every path, including insert conflicts.
    const [winner] = await service.listAffiliateCodes({ id: stored.code_id }, { take: 1 })
    if (!winner) {
      return { ok: false, reason: "invalid_code" }
    }
    return {
      ok: true,
      action: merge.action,
      code: {
        code_id: winner.id,
        code: winner.code,
        code_key: winner.code_key,
        affiliate_id: winner.affiliate_id,
        promotion_code: winner.promotion_code ?? null,
      },
    }
  }, { timeout: 15, expire: 120 })
}
