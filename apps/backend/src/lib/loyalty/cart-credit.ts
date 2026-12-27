import { withDataWriteLock } from "../data-requests/writer-guard"
import {
  createCartCreditLinesWorkflow,
  deleteCartCreditLinesWorkflow,
  refreshPaymentCollectionForCartWorkflow,
  transferCartCustomerWorkflow,
} from "@medusajs/medusa/core-flows"
import type { ILockingModule } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { toCents } from "../../modules/affiliate/lib/money"
import { cartIsLocked, CART_LOCKED_MESSAGE } from "../../modules/crypto-payment/lib/cart-lock"
import { previewEarnCents } from "../../modules/loyalty/lib/earn"
import { clampRedeemCents, maxRedeemCents, type RedeemCap } from "../../modules/loyalty/lib/redeem"
import type { LoyaltySettings } from "../../modules/loyalty/lib/settings"
import {
  capFor,
  cartMoney,
  creditPaymentCommitted,
  loadCartForCredit,
  storeCreditLinesOf,
  type CartForCredit,
  type CartMoney,
} from "./cart-money"
import { ensureAccount, findAccount, loggerOf, loyaltyService, STORE_CREDIT_REFERENCE, type Scope } from "./service"

// Store credit at checkout (R2), as a Medusa-native cart CREDIT LINE (reference "store-credit"):
//  - the cart total, the payment collection, every payment provider and the crypto/Cash App exact amounts see the
//    reduced total; shipping tiers (item_total) and promotions are untouched, because a credit line is not a discount;
//  - completeCartWorkflow copies the line to the order, whose total is therefore what was charged;
//  - the credit is RESERVED (loyalty_hold) while it is on a cart, so two carts or two checkouts cannot spend the same
//    money, and re-checked server-side by the checkout guard (guard.ts). It is debited from the ledger when the order is placed.
// The amount is always computed here from the cart and the account; nothing the browser sends is trusted but the
// request to use "all" or "this much", which is clamped to the cap.

export type CartCreditState = {
  /** A GET changed credit lines or payment totals; callers must reload the cart. */
  cart_repaired: boolean
  /** The programme is on. Off: nothing earns or redeems (balances still show). */
  enabled: boolean
  /** Signed in with a cart that belongs to the customer. */
  signed_in: boolean
  applied_cents: number
  /** Most that could be applied to this cart now (what is applied counts). */
  max_cents: number
  /** Usable balance for this cart (balance less holds on other carts). */
  available_cents: number
  balance_cents: number
  /** Why nothing can be applied: clawback | below_minimum | no_balance | nothing_payable | signed_out | disabled. */
  reason: string | null
  min_order_cents: number
  max_percent: number
  /** What the cart would earn once paid (cents), when the programme is on. */
  earn_cents: number
  earn_rate_percent: number
}

function emptyState(settings: LoyaltySettings, patch: Partial<CartCreditState> = {}): CartCreditState {
  return {
    cart_repaired: false,
    enabled: settings.program_enabled,
    signed_in: false,
    applied_cents: 0,
    max_cents: 0,
    available_cents: 0,
    balance_cents: 0,
    reason: null,
    min_order_cents: settings.min_redeem_order_cents,
    max_percent: settings.max_redeem_percent,
    earn_cents: 0,
    earn_rate_percent: 0,
    ...patch,
  }
}

function earnPreview(settings: LoyaltySettings, cart: CartForCredit, money: CartMoney) {
  if (!settings.program_enabled) {
    return { cents: 0, ratePercent: 0 }
  }
  const itemSubtotal = toCents(cart.item_subtotal)
  const discount = Math.max(0, itemSubtotal - money.itemBasisCents)
  return previewEarnCents({
    itemSubtotalCents: itemSubtotal,
    discountSubtotalCents: discount,
    storeCreditCents: money.appliedCents,
    tiers: settings.earn_tiers,
    multiplierPercent: settings.earn_multiplier_percent,
  })
}

async function withCartLock<T>(scope: Scope, cartId: string, fn: () => Promise<T>): Promise<T> {
  let locking: ILockingModule | null = null
  try {
    locking = scope.resolve<ILockingModule>(Modules.LOCKING)
  } catch {
    locking = null
  }
  if (!locking) {
    return fn()
  }
  return withDataWriteLock(scope, () => locking!.execute(`loyalty-cart:${cartId}`, fn, { timeout: 10, expire: 30 }))
}

/**
 * A signed-in shopper's bag is created before the cart knows the customer (the storefront links it at checkout, when the
 * email is typed). Credit is spent by a customer, so a cart that belongs to nobody is linked to the signed-in caller first,
 * exactly what Medusa's own cart transfer does. A cart that belongs to someone else is never touched.
 */
async function claimIfUnowned(scope: Scope, cartId: string, customerId: string): Promise<void> {
  const cart = await loadCartForCredit(scope, cartId)
  // Never transfer a cart a crypto payment holds or that already carries committed credit payment (the core
  // transfer route is refused by the same lock); requireOwnCart answers such an unowned cart with the lock message.
  if (cart && !cart.customer_id && !cart.completed_at && !cartIsLocked(cart as never) && !creditPaymentCommitted(cart)) {
    await transferCartCustomerWorkflow(scope as never).run({ input: { id: cartId, customer_id: customerId } })
  }
}

async function requireOwnCart(scope: Scope, cartId: string, customerId: string): Promise<CartForCredit> {
  await claimIfUnowned(scope, cartId, customerId)
  const cart = await loadCartForCredit(scope, cartId)
  // An unowned cart that is locked or committed answers with the lock message (nothing was transferred), before
  // the ownership check; a cart owned by someone else still answers exactly like a missing one.
  if (cart && !cart.customer_id && !cart.completed_at && (cartIsLocked(cart as never) || creditPaymentCommitted(cart))) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, CART_LOCKED_MESSAGE, "shopper_refusal")
  }
  if (!cart || cart.customer_id !== customerId) {
    // The same answer for "no such cart" and "someone else's cart".
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Cart not found")
  }
  if (cart.completed_at) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This cart is already placed", "shopper_refusal")
  }
  if (cartIsLocked(cart as never) || creditPaymentCommitted(cart)) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, CART_LOCKED_MESSAGE, "shopper_refusal")
  }
  return cart
}

/**
 * The cart's store-credit position. For a signed-in owner it also repairs drift: credit that no longer fits the cart
 * (items removed, a discount added, the balance changed, the programme switched off) is lowered or removed, so what
 * the shopper sees is what the checkout guard will accept.
 */
export async function getCartCreditState(scope: Scope, cartId: string, customerId: string | null): Promise<CartCreditState> {
  const service = loyaltyService(scope)
  const settings = await service.getSettings()
  // A read never claims a cart: claiming happens only on apply/remove, after the crypto lock and committed-credit checks.
  const cart = await loadCartForCredit(scope, cartId)
  if (!cart || (customerId && cart.customer_id && cart.customer_id !== customerId)) {
    // The same answer, and no earn preview, for "no such cart" and "someone else's cart".
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Cart not found")
  }
  const money = cartMoney(cart)
  const preview = earnPreview(settings, cart, money)
  if (!customerId || cart.customer_id !== customerId) {
    return emptyState(settings, {
      reason: settings.program_enabled ? "signed_out" : "disabled",
      earn_cents: preview.cents,
      earn_rate_percent: preview.ratePercent,
    })
  }
  return withCartLock(scope, cartId, async () => {
    const fresh = (await loadCartForCredit(scope, cartId)) ?? cart
    const freshMoney = cartMoney(fresh)
    const account = await findAccount(scope, customerId)
    const lines = storeCreditLinesOf(fresh)
    const committed = creditPaymentCommitted(fresh)
    let repaired = false
    if (!account) {
      if (lines.length && !fresh.completed_at && !committed) {
        await clearCredit(scope, fresh)
        repaired = true
      }
      const p = earnPreview(settings, fresh, { ...freshMoney, appliedCents: 0 })
      return emptyState(settings, {
        signed_in: true,
        cart_repaired: repaired,
        reason: settings.program_enabled ? "no_balance" : "disabled",
        earn_cents: p.cents,
        earn_rate_percent: p.ratePercent,
      })
    }
    const avail = await service.availableForCart(account.id, cartId)
    const cap = settings.program_enabled
      ? capFor(settings, freshMoney, avail)
      : ({ maxCents: 0, reason: null } as RedeemCap)
    let applied = freshMoney.appliedCents
    if (lines.length && !fresh.completed_at && !committed && await hasForeignHold(service, fresh, account.id)) {
      // A customer transfer must release inherited credit before the new customer can reserve their own money.
      await clearCredit(scope, fresh)
      applied = 0
      repaired = true
    }
    if (applied > 0 && !fresh.completed_at && !committed && (applied > cap.maxCents || lines.length > 1 || !settings.program_enabled)) {
      // Drift: lower to the cap (or remove).
      applied = await setCredit(scope, fresh, account, Math.min(applied, cap.maxCents))
      repaired = true
    }
    const after = repaired ? ((await loadCartForCredit(scope, cartId)) ?? fresh) : fresh
    const afterMoney = cartMoney(after)
    const p = earnPreview(settings, after, afterMoney)
    const summary = await service.summarize(account.id)
    return emptyState(settings, {
      signed_in: true,
      cart_repaired: repaired,
      applied_cents: afterMoney.appliedCents,
      max_cents: settings.program_enabled ? capFor(settings, afterMoney, avail).maxCents : 0,
      available_cents: avail.available_cents,
      balance_cents: summary.store_credit_cents,
      reason: !settings.program_enabled ? "disabled" : cap.maxCents > 0 || afterMoney.appliedCents > 0 ? null : cap.reason,
      earn_cents: p.cents,
      earn_rate_percent: p.ratePercent,
    })
  })
}

async function hasForeignHold(service: ReturnType<typeof loyaltyService>, cart: CartForCredit, accountId: string): Promise<boolean> {
  const ids = storeCreditLinesOf(cart).map((line) => line.hold_id).filter((id): id is string => !!id)
  if (!ids.length) return false
  const holds = await service.listLoyaltyHolds({ id: ids }, { take: ids.length })
  return holds.some((hold) => hold.account_id !== accountId || hold.customer_id !== cart.customer_id || hold.cart_id !== cart.id)
}

async function refreshPayment(scope: Scope, cart: CartForCredit, enabled = true) {
  if (enabled && cart.payment_collection?.id) {
    await refreshPaymentCollectionForCartWorkflow(scope as never).run({ input: { cart_id: cart.id } })
  }
}

/** Removes every store-credit line from the cart and releases its hold. */
async function clearCredit(scope: Scope, cart: CartForCredit, refresh = true) {
  const lines = storeCreditLinesOf(cart)
  if (lines.length) {
    await deleteCartCreditLinesWorkflow(scope as never).run({ input: { id: lines.map((l) => l.id) } })
  }
  await loyaltyService(scope).releaseHold(cart.id)
  if (lines.length) {
    await refreshPayment(scope, cart, refresh)
  }
}

/**
 * Makes the cart carry exactly `amount` of store credit: reserve first (atomic, fails when the credit is not there),
 * then write the credit line. A failure after the reservation releases it. Returns the amount now applied.
 */
async function setCredit(
  scope: Scope,
  cart: CartForCredit,
  account: { id: string },
  amount: number,
  refresh = true
): Promise<number> {
  const service = loyaltyService(scope)
  const lines = storeCreditLinesOf(cart)
  if (amount <= 0) {
    await clearCredit(scope, cart, refresh)
    return 0
  }
  if (lines.length === 1 && lines[0].cents === amount) {
    // Same amount: make sure the reservation matches and nothing else is needed.
    const same = await service.reserveHold({ account_id: account.id, customer_id: cart.customer_id as string, cart_id: cart.id, amount_cents: amount, hold_id: lines[0].hold_id })
    if (same.id === lines[0].hold_id) return amount
  }
  const hold = await service.reserveHold({
    account_id: account.id,
    customer_id: cart.customer_id as string,
    cart_id: cart.id,
    amount_cents: amount,
  })
  try {
    if (lines.length) {
      await deleteCartCreditLinesWorkflow(scope as never).run({ input: { id: lines.map((l) => l.id) } })
    }
    // The workflow takes a LIST: given a single object it writes nothing and still succeeds.
    const { result } = await createCartCreditLinesWorkflow(scope as never).run({
      input: [
        {
          cart_id: cart.id,
          amount: amount / 100,
          reference: STORE_CREDIT_REFERENCE,
          reference_id: hold.id,
          metadata: { customer_id: cart.customer_id, program: "rapid-fire-rewards" },
        },
      ] as never,
    })
    const created = (Array.isArray(result) ? result[0] : undefined) as { id?: string } | undefined
    if (!created?.id) {
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "The store credit line was not written")
    }
    await service.attachCreditLine(hold.id, created.id)
  } catch (error) {
    loggerOf(scope).error(`[rewards] writing the credit line for cart ${cart.id} failed: ${(error as Error).message}`)
    // The cart may now carry no credit: release the hold so nothing stays reserved for nothing.
    const check = await loadCartForCredit(scope, cart.id)
    if (!check || storeCreditLinesOf(check).length === 0) {
      await service.releaseHold(cart.id)
    }
    throw error
  }
  await refreshPayment(scope, cart, refresh)
  return amount
}

/**
 * The cart-settle step (src/lib/cart-settle.ts): runs after every cart change, before Medusa refreshes the payment
 * collection. Credit that no longer fits the cart (an item removed, a discount or the payment-method fee changed the
 * total, the balance moved, the programme was switched off) is lowered to the cap or removed. It never raises an
 * amount and never touches a cart without store credit. The caller refreshes the payment collection.
 */
export async function settleStoreCredit(scope: Scope, cartId: string): Promise<void> {
  const quick = await loadCartForCredit(scope, cartId)
  if (!quick || quick.completed_at || creditPaymentCommitted(quick) || storeCreditLinesOf(quick).length === 0) {
    return
  }
  await withCartLock(scope, cartId, async () => {
    const cart = await loadCartForCredit(scope, cartId)
    if (!cart || cart.completed_at || creditPaymentCommitted(cart)) {
      return
    }
    const lines = storeCreditLinesOf(cart)
    if (!lines.length) {
      return
    }
    const service = loyaltyService(scope)
    const settings = await service.getSettings()
    const account = cart.customer_id ? await findAccount(scope, cart.customer_id) : null
    const money = cartMoney(cart)
    if (!account || !settings.program_enabled || await hasForeignHold(service, cart, account.id)) {
      await clearCredit(scope, cart, false)
      return
    }
    const avail = await service.availableForCart(account.id, cartId)
    const cap = capFor(settings, money, avail)
    if (money.appliedCents > cap.maxCents || lines.length > 1) {
      await setCredit(scope, cart, account, Math.min(money.appliedCents, cap.maxCents), false)
    }
  })
}

/** Applies store credit to a signed-in customer's cart: `requestedCents` null means as much as allowed. */
export async function applyStoreCredit(
  scope: Scope,
  input: { cartId: string; customerId: string; requestedCents: number | null }
): Promise<CartCreditState> {
  const service = loyaltyService(scope)
  const settings = await service.getSettings()
  if (!settings.program_enabled) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Store credit is not available right now", "shopper_refusal")
  }
  await withCartLock(scope, input.cartId, async () => {
    const cart = await requireOwnCart(scope, input.cartId, input.customerId)
    const account = await findAccount(scope, input.customerId)
    if (!account) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "You have no store credit to use", "shopper_refusal")
    }
    const avail = await service.availableForCart(account.id, cart.id)
    const money = cartMoney(cart)
    const cap = capFor(settings, money, avail)
    if (cap.maxCents <= 0) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, reasonMessage(cap.reason, settings), "shopper_refusal")
    }
    const amount = clampRedeemCents(input.requestedCents, cap)
    if (amount <= 0) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Enter an amount of store credit to use", "shopper_refusal")
    }
    await setCredit(scope, cart, account, amount)
  })
  return getCartCreditState(scope, input.cartId, input.customerId)
}

export async function removeStoreCredit(scope: Scope, input: { cartId: string; customerId: string }): Promise<CartCreditState> {
  await withCartLock(scope, input.cartId, async () => {
    const cart = await requireOwnCart(scope, input.cartId, input.customerId)
    await clearCredit(scope, cart)
  })
  return getCartCreditState(scope, input.cartId, input.customerId)
}

/** Plain-language reason for a refusal (the storefront shows these). */
export function reasonMessage(reason: string | null, settings: LoyaltySettings): string {
  const min = `$${(settings.min_redeem_order_cents / 100).toFixed(2)}`
  switch (reason) {
    case "clawback":
      return "Store credit is paused until a recent refund adjustment is covered by your next rewards"
    case "below_minimum":
      return `Store credit can be used on orders of ${min} or more (before shipping)`
    case "no_balance":
      return "You have no store credit available to use"
    case "nothing_payable":
      return "This order is too small to use store credit on"
    default:
      return "Store credit cannot be used on this order"
  }
}

// Exported for the checkout guard.
export { capFor, cartMoney, loadCartForCredit, storeCreditLinesOf, withCartLock, ensureAccount }
export { CART_CREDIT_FIELDS } from "./cart-money"
export type { CartForCredit, CartMoney, CreditLineView } from "./cart-money"
