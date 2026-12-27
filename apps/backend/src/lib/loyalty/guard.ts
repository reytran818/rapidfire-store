import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { capFor, cartMoney, creditPaymentCommitted, loadCartForCredit, storeCreditLinesOf } from "./cart-money"
import { loyaltyService, STORE_CREDIT_REFERENCE } from "./service"

// Validate before a quote/session and at completion. Once money moves, only the recorded reservation's integrity
// applies: changed programme rules or a later clawback must not strand a payment. Renewal is atomic with balance
// validation under the account lock, so a stale expiry worker cannot free credit while completion is using it.

const REFUSAL = "Your store credit no longer fits this order. Please review it in your cart and try again."

export async function assertStoreCreditValid(container: Pick<MedusaContainer, "resolve">, cartId: string, options: { phase?: "before-payment" | "completion" } = {}): Promise<void> {
  try {
    container.resolve(ContainerRegistrationKeys.QUERY)
  } catch {
    // A container without the query service (a unit test of another guard): there is nothing to check.
    return
  }
  // A failure to read the cart is NOT swallowed: the order is refused rather than completed unchecked.
  const cart = await loadCartForCredit(container, cartId)
  if (!cart || cart.completed_at) {
    return
  }
  // Other credit lines (the payment-method discount or fee) belong to other guards; only ours is checked here.
  const lines = storeCreditLinesOf(cart)
  if (!lines.length) {
    return
  }
  if (lines.length > 1) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, REFUSAL, "shopper_refusal")
  }
  const line = lines[0]
  if (!line.hold_id || line.cents <= 0) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, REFUSAL, "shopper_refusal")
  const service = loyaltyService(container)
  const committed = creditPaymentCommitted(cart, options)
  const settings = committed ? null : await service.getSettings()
  if (settings && !settings.program_enabled) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Store credit is not available right now. Please remove it from your cart and try again.", "shopper_refusal")
  }
  if (!cart.customer_id) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, REFUSAL, "shopper_refusal")
  }
  const [account] = await service.listLoyaltyAccounts({ customer_id: cart.customer_id }, { take: 1 })
  if (!account) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, REFUSAL, "shopper_refusal")
  }
  const money = cartMoney(cart)
  if (money.totalBeforeCreditCents - line.cents <= 0) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, REFUSAL, "shopper_refusal")
  }
  if (!committed) {
    const avail = await service.availableForCart(account.id, cart.id)
    const cap = capFor(settings!, money, avail)
    if (line.cents > cap.maxCents) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, REFUSAL, "shopper_refusal")
  }
  const [hold] = await service.listLoyaltyHolds({ id: line.hold_id, cart_id: cart.id, status: ["active", "released"] }, { take: 1 })
  if (!hold || hold.id !== line.hold_id || hold.customer_id !== cart.customer_id || hold.account_id !== account.id || hold.amount_cents !== line.cents) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, REFUSAL, "shopper_refusal")
  }
  try {
    const renewed = await service.reserveHold({ account_id: account.id, customer_id: cart.customer_id, cart_id: cart.id, amount_cents: line.cents, hold_id: line.hold_id, preserve_terms: committed })
    if (renewed.id !== line.hold_id) throw new Error("Recorded reservation was replaced")
  } catch {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, REFUSAL, "shopper_refusal")
  }
}

export { STORE_CREDIT_REFERENCE }
