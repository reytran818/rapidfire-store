import { randomUUID } from "node:crypto"
import type { CashAppCheckoutAdmission } from "../modules/cashapp-payment/lib/ledger-types"
import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import {
  assertCashAppCheckoutAllowed,
  cashAppCheckoutDeps,
  cashAppSessionsOf,
  releaseCashAppAdmission,
} from "../modules/cashapp-payment/lib/abuse"
import { assertDeliveryWindow } from "./delivery/guard"
import { hasValidAgeVerification } from "./age-verification"
import { checkoutIpDigestFor } from "./client-ip"
import { assertCryptoCheckoutAllowed } from "./crypto-payments"
import { assertNoSystemPaymentInProduction } from "./payment-providers"
import { assertStoreCreditValid } from "./loyalty/guard"
import { assertCartPoolStock } from "./inventory/cart-pool-stock"
import { assertCartLinesStillSold } from "./inventory/cart-line-availability"
import { assertHandOverEnded } from "./octopay/hand-over"
import { assertDealsAndFeesRules } from "./pricing-rules/guard"

type CartForValidation = {
  id: string
  email?: string | null
  completed_at?: unknown
  customer_id?: string | null
  customer?: { id?: string | null } | null
  metadata?: Record<string, unknown> | null
  payment_collection?: {
    payment_sessions?: Array<{
      id?: string
      provider_id?: string | null
      status?: string | null
      data?: Record<string, unknown> | null
    } | null> | null
  } | null
}

// Everything a cart must satisfy before completeCartWorkflow may create the
// order. Medusa allows a single handler per workflow hook, so every checkout
// guard lives here (registered in src/workflows/hooks/validate-age.ts):
//  1. production never accepts the always-authorizing system payment provider;
//  2. the buyer holds a genuine, HMAC-signed 21+ attestation for this cart;
//  3. store credit on the cart (a credit line) is still reserved for this customer and within the cap;
//  4. every line is still a published product in the cart's sales channel (never refused once money has moved);
//  5. the cart is not paid at the main store, and no payment page of it is open there (never refused once money has moved here);
//  6. the sizes of one shared pool add up to no more than its stock (never refused once money has moved).
export function validateCartForCompletion(
  cart: CartForValidation,
  options: {
    env?: Record<string, string | undefined>
    secret?: string
  } = {}
): void {
  assertNoSystemPaymentInProduction(cart, options.env)
  assertCryptoCheckoutAllowed(cart, options.env)

  if (!hasValidAgeVerification(cart.metadata, cart.id, options.secret)) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Age verification required",
      "shopper_refusal"
    )
  }
}

/**
 * The validate hook body: the synchronous checks above, then (Cash App carts
 * only) the asynchronous Cash App guard: a canceled payment on an authorized
 * session is refused, and the open-unpaid cap per email, customer and client
 * IP (CASHAPP_MAX_OPEN_UNPAID) applies. The client IP was recorded for this
 * cart by the recordCheckoutClientIp middleware on POST /store/carts/:id/complete.
 *
 * Returns a promise only when there is asynchronous work, so carts that fail
 * the synchronous checks throw straight away.
 */
export function runCheckoutGuards(
  cart: CartForValidation,
  container?: Pick<MedusaContainer, "resolve">,
  options: { admission?: CashAppCheckoutAdmission } = {}
): void | Promise<void> {
  validateCartForCompletion(cart)
  if (!container) {
    return
  }
  const admission = options.admission ?? { cart_id: cart.id, token: randomUUID(), workflow_id: null, transaction_id: null }
  const sessions = cashAppSessionsOf(cart)
  const cashApp = sessions.length
    ? checkoutIpDigestFor(cart.id).then((clientIpDigest) =>
        assertCashAppCheckoutAllowed(cart, { ...cashAppCheckoutDeps(container, { clientIpDigest }), admission })
      )
    : undefined
  // Rewards: store credit on the cart must still be reserved, within the cap and the customer's (lib/loyalty/guard.ts).
  // Deals & fees: payment-method price line, first-order shipping, promotion caps and deal bundles (lib/pricing-rules/guard.ts).
  return Promise.resolve(cashApp)
    .then(() => assertDeliveryWindow(container, cart.id, false, { phase: "completion" }))
    .then(() => assertStoreCreditValid(container, cart.id, { phase: "completion" }))
    .then(() => assertDealsAndFeesRules(container, cart as Parameters<typeof assertDealsAndFeesRules>[1], { phase: "completion" }))
    // Every line must still be a published product in the cart's sales channel (lib/inventory/cart-line-availability.ts); refused while nothing is paid, a paid cart is placed and staff are alerted.
    .then(() => assertCartLinesStillSold(container, cart, { phase: "completion" }))
    // Main Store: a cart that was paid at the main store is no order here, and its open payment page there is closed first (lib/octopay/hand-over.ts).
    .then(() => assertHandOverEnded(container, cart))
    // Stock: the cart's sizes of one shared pool, summed (lib/inventory/cart-pool-stock.ts). Refused while nothing is paid; a paid cart is placed and staff are alerted.
    .then(() => assertCartPoolStock(container, cart, { phase: "completion" }))
    .catch(async (error) => {
      if (sessions.length && !cart.completed_at) {
        try {
          await releaseCashAppAdmission(cashAppCheckoutDeps(container), sessions.map((s) => s.id), admission.token)
        } catch {
          // Retaining a reservation is safe. Terminal workflow reconciliation or
          // retry of the original cart repairs an interrupted cleanup.
        }
      }
      throw error
    })
}
