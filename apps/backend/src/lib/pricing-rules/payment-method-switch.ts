import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { deletePaymentSessionsWorkflow, refreshPaymentCollectionForCartWorkflow } from "@medusajs/medusa/core-flows"
import { setPaymentMethodPricingWorkflow } from "../../workflows/payment-pricing/set-payment-method-pricing"
import { assertCryptoPaymentsEnabled } from "../crypto-payments"
import type { PaymentAdjustment } from "./payment-method"
import { loadCartForPricing } from "./payment-pricing-step"

/**
 * The payment-method route: the shopper picked `providerId` (null = none yet).
 *  1. sessions of any other provider are dropped, so no stale session decides which provider is "chosen";
 *  2. the crypto discount / Cash App fee line is set for the chosen provider from the cart's own totals;
 *  3. the rest of the cart-settle list runs (promotion caps, store credit that must still fit the new total);
 *  4. Medusa refreshes the payment collection (the amount moves, so its sessions are deleted and the next
 *     session, a crypto quote or Cash App instructions, is built for the final price).
 */
export async function applyPaymentMethodPricing(
  container: MedusaContainer,
  cartId: string,
  providerId: string | null
): Promise<{ adjustment: PaymentAdjustment | null }> {
  assertCryptoPaymentsEnabled(providerId)
  // Two quick clicks on different methods must not interleave (a second line, a session for the wrong provider). A
  // key of its own: the cart lock is taken by the refresh workflows this calls, so it cannot be held here.
  const locking = container.resolve(Modules.LOCKING) as { execute: <T>(keys: string, job: () => Promise<T>, args?: { timeout?: number }) => Promise<T> }
  return locking.execute(`payment-pricing:${cartId}`, () => switchPaymentMethod(container, cartId, providerId), { timeout: 10 })
}

async function switchPaymentMethod(
  container: MedusaContainer,
  cartId: string,
  providerId: string | null
): Promise<{ adjustment: PaymentAdjustment | null }> {
  const before = await loadCartForPricing(container, cartId)
  const stale = (before?.payment_collection?.payment_sessions ?? [])
    .filter((s) => !providerId || s.provider_id !== providerId)
    .map((s) => s.id)
  if (stale.length) {
    await deletePaymentSessionsWorkflow(container).run({ input: { ids: stale } })
  }
  // The line write runs inside a workflow that holds the cart lock (see the workflow), never beside the refresh hook.
  const { result } = await setPaymentMethodPricingWorkflow(container).run({ input: { cart_id: cartId, provider_id: providerId } })
  const adjustment = (result as { adjustment: PaymentAdjustment | null }).adjustment
  if (before?.payment_collection) {
    await refreshPaymentCollectionForCartWorkflow(container).run({ input: { cart_id: cartId } })
  }
  return { adjustment }
}
