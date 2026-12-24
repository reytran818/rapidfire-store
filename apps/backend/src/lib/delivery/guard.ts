import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import type DeliveryModuleService from "../../modules/delivery/service"
import { CRYPTO_LEDGER_MODULE } from "../../modules/crypto-payment/ledger"
import {
  hashesOf,
  type SessionStateLedger,
} from "../../modules/crypto-payment/lib/state"
import { acceptanceWindow } from "../../modules/crypto-payment/lib/session"
import { sessionLocksCart } from "../../modules/crypto-payment/lib/cart-lock"
import { cartMoneyHeldAtCompletion } from "../pricing-rules/guard"

export function decideDeliveryGuard(
  enabled: boolean,
  problem: string | null,
  moneyMoved: boolean,
  recorded: boolean,
) {
  if (!enabled) return { refuse: null, alert: false }
  if (moneyMoved && !recorded)
    return {
      refuse:
        "Delivery window was not recorded before payment. Staff assistance is required.",
      alert: false,
    }
  return { refuse: moneyMoved ? null : problem, alert: moneyMoved && !!problem }
}
export type DeliveryScope = { resolve(key: string): any }
export function deliveryService(scope: DeliveryScope): DeliveryModuleService {
  return scope.resolve("delivery")
}
export const DELIVERY_CART_FIELDS = [
  "id",
  "completed_at",
  "shipping_address.postal_code",
  "payment_collection.id",
  "payment_collection.payment_sessions.id",
  "payment_collection.payment_sessions.created_at",
  "payment_collection.payment_sessions.provider_id",
  "payment_collection.payment_sessions.status",
  "payment_collection.payment_sessions.data",
]
export async function deliveryCart(scope: DeliveryScope, cartId: string) {
  const { data } = await scope.resolve(ContainerRegistrationKeys.QUERY).graph({
    entity: "cart",
    fields: DELIVERY_CART_FIELDS,
    filters: { id: cartId },
  })
  const cart = data[0]
  if (!cart)
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Cart not found")
  return cart
}
export function deliveryMoneyMoved(cart: {
  payment_collection?: {
    payment_sessions?: Array<{
      provider_id?: string | null
      status?: string | null
      data?: Record<string, unknown> | null
    }> | null
  } | null
}): boolean {
  return (cart.payment_collection?.payment_sessions ?? []).some(
    (s) =>
      ["authorized", "captured"].includes(String(s.status)) ||
      sessionLocksCart(s),
  )
}
export async function assertDeliveryWindow(
  scope: DeliveryScope,
  cartId: string,
  bind = false,
  options: { phase?: "before-payment" | "completion" } = {},
) {
  const service = deliveryService(scope)
  const cart = await deliveryCart(scope, cartId)
  if (cart.completed_at) return
  // The gateway can hold the card payment while its selected native session is still pending.
  // Extend the boundary only at completion; a new payment must still satisfy today's window rules.
  const completion = options.phase === "completion"
  const held = deliveryMoneyMoved(cart)
  const moneyMoved = held ||
    (completion && cartMoneyHeldAtCompletion(cart.payment_collection?.payment_sessions))
  const hold = await service.mutate({
    action: bind ? "bind" : "validate",
    cart_id: cartId,
    zip: cart.shipping_address?.postal_code,
    collection_id: cart.payment_collection?.id ?? `cart:${cartId}`,
    money_moved: moneyMoved,
    payment_started_at: deliveryPaymentStartedAt(cart, completion && !held),
  })
  if (hold?.needs_attention) {
    // The durable flag and notice job survive a missing or failing logger.
    try {
      scope
        .resolve(ContainerRegistrationKeys.LOGGER)
        .warn(
          `[delivery] paid cart ${cartId} needs staff attention: delivery promise changed`,
        )
    } catch {
      /* Completion must not depend on logging. */
    }
  }
}

// All attempts that can account for moved money must predate installation.
// A missing timestamp cannot be replaced with cart metadata or collection age.
export function deliveryPaymentStartedAt(
  cart: any,
  includePending = false,
): string | null {
  const moved = (cart.payment_collection?.payment_sessions ?? []).filter(
    (s: any) =>
      deliveryMoneyMoved({ payment_collection: { payment_sessions: [s] } }) ||
      (includePending &&
        ["pending", "requires_more", "pending_authorization"].includes(
          String(s.status),
        )),
  )
  if (!moved.length) return null
  const times = moved.map((s: any) =>
    s.created_at ? new Date(s.created_at).getTime() : NaN,
  )
  return times.every(Number.isFinite)
    ? new Date(Math.max(...times)).toISOString()
    : null
}

export async function deliveryPaymentRecovery(
  scope: DeliveryScope,
  cartId: string,
) {
  const cart = await deliveryCart(scope, cartId)
  if (cart.completed_at) return { eligible: false, binding: null }
  const moneyMoved = deliveryMoneyMoved(cart)
  const awaitingSettlement = (
    cart.payment_collection?.payment_sessions ?? []
  ).some((session: { status?: string | null }) =>
    ["pending", "requires_more", "pending_authorization"].includes(
      String(session.status),
    ),
  )
  if (!moneyMoved && !awaitingSettlement)
    return { eligible: false, binding: null }
  const service = deliveryService(scope)
  const binding = await service.paymentBinding(
    cartId,
    cart.payment_collection?.id,
  )
  const startedAt = deliveryPaymentStartedAt(cart, true)
  const eligible =
    !!binding || (!!startedAt && (await service.preFeatureAttempt(startedAt)))
  // A bound attempt can settle before its webhook or transaction hash arrives.
  // Keep its status controls available; completion still runs the payment and
  // delivery guards before accepting the cart.
  const sessions = cart.payment_collection?.payment_sessions ?? []
  return {
    eligible,
    binding,
    reselection: await deliveryAttemptsRetirable(scope, sessions),
    renewal: !moneyMoved && !!binding?.enabled,
  }
}

export function canRetireDeliveryAttempt(session: any, now = Date.now()) {
  if (
    ["authorized", "captured"].includes(session.status) ||
    sessionLocksCart(session, now)
  )
    return false
  if (session.provider_id?.startsWith("pp_crypto_")) {
    // Keep every submitted transfer, including one still awaiting a late lookup.
    if (
      session.data?.pending_tx ||
      session.data?.tx ||
      session.data?.verification
    )
      return false
    if (!["pending", "error", "canceled"].includes(session.status)) return false
    const window = acceptanceWindow(session.data ?? {})
    return !!window && now > window.notAfter
  }
  // Unknown gateway attempts can settle independently of the browser.
  return ["error", "canceled"].includes(session.status)
}

export async function deliveryAttemptsRetirable(
  scope: DeliveryScope,
  sessions: any[],
) {
  if (!sessions.every((session) => canRetireDeliveryAttempt(session)))
    return false
  const crypto = sessions.filter((session) =>
    session.provider_id?.startsWith("pp_crypto_"),
  )
  if (!crypto.length) return true
  try {
    const ledger = scope.resolve(CRYPTO_LEDGER_MODULE) as SessionStateLedger
    for (const session of crypto) {
      const rows = await ledger.listCryptoSessionStates({
        payment_session_id: session.id,
      })
      if (
        rows.some(
          (row) =>
            row.status !== "closed" &&
            (hashesOf(row).length ||
              row.tx_hash ||
              row.first_submitted_at ||
              row.verified_at),
        )
      )
        return false
    }
    return true
  } catch {
    // Failure to read submission evidence cannot authorize its destruction.
    return false
  }
}
