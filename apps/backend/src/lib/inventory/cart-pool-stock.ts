import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { cartMoneyHasMoved } from "../pricing-rules/guard"
import { alertStaff, describeProblems, PAID_CART_NOT_PLACED_KIND, warnLine } from "./pool-stock-alert"
import { sessionLocksCart } from "../../modules/crypto-payment/lib/cart-lock"
import {
  holdsMoneyAtCompletion,
  loadPoolStock,
  orderIdOfCart,
  orderOwnEffect,
  poolProblems,
  PoolStockReadError,
  poolShortMessage,
  type PoolStock,
} from "./pool-stock-core"

// The cart-wide stock guard for shared pools. Medusa's completeCartWorkflow reserves line by line and never compares
// the SUM with the level (see pool-stock-core.ts), so sizes of one pool (8 + 12 units on 12 available) were accepted
// while one line of 13 was refused, and availability went negative.
//
// Three checks share one rule (pool-stock-core.ts):
//  1. assertCartPoolStock "before-payment": the routes that start a payment (pricing-rules/pre-money.ts).
//  2. assertCartPoolStock "completion": runCheckoutGuards, the one validate hook handler, BEFORE reservation.
//  3. assertNoOversoldReservation: the beforePaymentAuthorization hook, AFTER the cart reserved and BEFORE the payment
//     is authorized. An unpaid cart whose reservation left a pool below zero (the race the first two cannot see, or a
//     read that went stale) is refused here and Medusa's compensation removes the order and its reservation.
// After placement, oversold-order.ts alerts staff about any order that left a pool below zero.
//
// "Money has moved" is never refused (the house rule): while nothing is paid a shortfall or a failed read is refused with
// a shopper message; once money has moved the order is placed and staff are told. The one case this cannot honour is a
// line that ALONE exceeds the stock: Medusa itself refuses to reserve it, so a paid cart then ends without an order and
// staff are alerted that the customer has paid (PAID_CART_NOT_PLACED_KIND). Whether to backorder such a line is an owner
// question (docs/owner-decisions.md).

const READ_FAILED_MESSAGE = "We could not check stock for your cart just now. Please try again in a moment."

type CartForGuard = {
  id: string
  completed_at?: unknown
  payment_collection?: { payment_sessions?: Array<Record<string, unknown> | null> | null } | null
}

/**
 * phase "before-payment": nothing is paid; a shortfall or a failed read refuses. Once money has moved, does nothing.
 * phase "completion": same refusals while nothing is paid. A cart that holds money is never refused: a line that alone
 * exceeds the stock raises the "paid cart not placed" alert, and a sum above the stock is left to be placed and alerted
 * after placement. A cart that is already an order (replay) returns at once: its own reservations are not a shortfall.
 */
export async function assertCartPoolStock(
  container: Pick<MedusaContainer, "resolve">,
  cart: CartForGuard,
  options: { phase: "before-payment" | "completion" }
): Promise<void> {
  if (cart.completed_at) {
    return
  }
  const completion = options.phase === "completion"
  const held = (sessions: never) => (completion ? holdsMoneyAtCompletion(sessions) : cartMoneyHasMoved(sessions))
  const callerSessions = cart.payment_collection?.payment_sessions as never
  if (!completion && callerSessions && held(callerSessions)) {
    return
  }
  let stock: PoolStock | null = null
  let failure: PoolStockReadError | null = null
  try {
    stock = await loadPoolStock(container, { entity: "cart", id: cart.id })
  } catch (error) {
    failure = error instanceof PoolStockReadError ? error : new PoolStockReadError((error as Error).message, null)
  }
  if (stock?.completed_at) {
    return
  }
  const sessions = callerSessions ?? stock?.sessions ?? failure?.sessions ?? null
  const moneyHeld = !!sessions && held(sessions)
  if (moneyHeld && !completion) {
    return
  }
  if (failure) {
    if (moneyHeld) {
      warnLine(container, `[pool-stock] could not read stock after money moved on cart ${cart.id}; order completed unchecked: ${failure.message}`)
      return
    }
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, READ_FAILED_MESSAGE, "shopper_refusal")
  }
  if (!stock) {
    return
  }
  const problems = poolProblems(stock.lines, stock.levels, stock.backorderItems)
  if (!problems.length) {
    return
  }
  if (!moneyHeld) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, poolShortMessage(problems), "shopper_refusal")
  }
  // A line over the stock alone and an item with no level are the same case: Medusa refuses to reserve, so no order exists.
  const alone = problems.filter((p) => p.kind === "alone" || p.kind === "no_level")
  // A paid crypto cart is already followed by the crypto re-check job: it retries the completion and flags the row with
  // "PAID CRYPTO ORDER NEEDS STAFF ACTION" after five failures, so a second alert for it would only duplicate that one.
  const cryptoHolds = (sessions as Array<Record<string, unknown>>).some((x) => sessionLocksCart(x as never))
  if (alone.length && !cryptoHolds) {
    await alertStaff(
      container,
      {
        kind: PAID_CART_NOT_PLACED_KIND,
        cart_id: cart.id,
        order_id: null,
        reason: `A line is larger than the stock, or its item has no stock level at the sales channel, as read just before reservation, so Medusa will refuse to reserve it and the order is not placed: ${describeProblems(alone)}.`,
      },
      `PAID CART NOT PLACED, A LINE IS OVER STOCK NEEDS STAFF ACTION ${cart.id}: ${describeProblems(alone)}`,
      { once: cart.id }
    )
  }
}

/**
 * The beforePaymentAuthorization hook body. The cart has become an order and reserved; the payment is not authorized yet.
 * The order is judged by its OWN effect at the location it reserved from (ownEffectProblems): if its reservation took that
 * location past the stock and nothing is paid, throw, and the workflow's compensation removes the order and the
 * reservation. A cart that merely finds the pool below zero because a LATER cart reserved is not blamed. Reservations are
 * ordered by their creation time, so of two unpaid carts that overdraw one pool together the later one is refused; if
 * their timestamps tie both are, and a retry fixes it. Once money has moved it never throws. If nobody can tell whether
 * money moved (the cart cannot be read) the order stands; the order alert and the repair job still report it. Not reachable
 * on a replay: Medusa returns the existing order before this hook is declared.
 */
export async function assertNoOversoldReservation(container: Pick<MedusaContainer, "resolve">, cartId: string): Promise<void> {
  let cartStock: PoolStock | null = null
  let sessions: PoolStock["sessions"] | null = null
  try {
    cartStock = await loadPoolStock(container, { entity: "cart", id: cartId })
    sessions = cartStock?.sessions ?? null
  } catch (error) {
    sessions = error instanceof PoolStockReadError ? error.sessions : null
    warnLine(container, `[pool-stock] could not read the cart after reservation (${cartId}); order kept: ${(error as Error).message}`)
    return failOpenUnlessUnpaid(sessions)
  }
  if (!cartStock) {
    return
  }
  const held = holdsMoneyAtCompletion(sessions as never)
  let problems
  try {
    const orderId = await orderIdOfCart(container, cartId)
    if (!orderId) {
      warnLine(container, `[pool-stock] no order found for cart ${cartId} after reservation; order kept`)
      return
    }
    problems = (await orderOwnEffect(container, orderId)).problems
  } catch (error) {
    if (held) {
      warnLine(container, `[pool-stock] could not read stock after reservation on a cart holding money (${cartId}); order kept: ${(error as Error).message}`)
      return
    }
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, READ_FAILED_MESSAGE, "shopper_refusal")
  }
  if (problems.length && !held) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, poolShortMessage(problems), "shopper_refusal")
  }
}

function failOpenUnlessUnpaid(sessions: PoolStock["sessions"] | null): void {
  if (sessions && !holdsMoneyAtCompletion(sessions as never)) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, READ_FAILED_MESSAGE, "shopper_refusal")
  }
}
