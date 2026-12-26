import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { assertCryptoPaymentsEnabled } from "../crypto-payments"
import { assertCartPoolStock } from "../inventory/cart-pool-stock"
import { assertCartLinesStillSold } from "../inventory/cart-line-availability"
import { endHandOver } from "../octopay/hand-over"
import { assertDealsAndFeesRules, type CartForPricingGuard } from "./guard"

// The Deals & fees guard BEFORE money can move. completeCartWorkflow runs it at the end, but a crypto quote fixes an exact
// amount, and an OctoSwitch review or payment session fixes what the card will be charged: a stale price (a rate changed,
// a deal edited, first-order shipping no longer true) must be refused here, while nothing has been paid, instead of
// stranding a payment later. Registered by dealsRoutes (src/lib/pricing-rules/routes.ts) on:
//   POST /store/payment-collections/:id/payment-sessions  (any provider, incl. the crypto quote)
//   POST /store/crypto/payment-sessions/:id/select        (re-quote)
//   POST /store/octocart/review, /store/octocart/payment-session

type Query = { graph(args: Record<string, unknown>): Promise<{ data: unknown[] }> }

const CART_FIELDS = [
  "id",
  "completed_at",
  "email",
  "customer_id",
  "customer.id",
  "total",
  "currency_code",
  "item_total",
  "item_subtotal",
  "shipping_total",
  "credit_lines.*",
  "items.*",
  "items.adjustments.*",
  "shipping_methods.id",
  "shipping_methods.amount",
  "shipping_methods.shipping_option_id",
  "shipping_methods.adjustments.*",
  "payment_collection.amount",
  "payment_collection.payment_sessions.*",
]

type LoadedCart = CartForPricingGuard & { completed_at?: unknown; payment_collection?: { amount?: unknown; payment_sessions?: unknown[] } | null }

export async function loadCartForGuard(query: Query, cartId: string): Promise<LoadedCart | null> {
  const { data } = await query.graph({ entity: "cart", fields: CART_FIELDS, filters: { id: cartId } })
  return (data[0] as LoadedCart | undefined) ?? null
}

/**
 * Runs the full guard for a cart before a payment is created. `provider` is the provider about to get a session
 * (it stands in for the not-yet-created session, priced at the collection's amount).
 */
export async function assertCartPricedForPayment(
  container: { resolve: (key: string) => unknown },
  cartId: string,
  provider: string | null
): Promise<void> {
  assertCryptoPaymentsEnabled(provider)
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as Query
  const cart = await loadCartForGuard(query, cartId)
  if (!cart || cart.completed_at) {
    return
  }
  const checked: CartForPricingGuard = provider
    ? {
        ...cart,
        payment_collection: {
          payment_sessions: [{ provider_id: provider, status: "pending", amount: cart.payment_collection?.amount ?? cart.total }],
        },
      }
    : cart
  await assertDealsAndFeesRules(container as never, checked)
  // A line whose product was unpublished or de-listed since it was added: refused while nothing is paid (src/lib/inventory/cart-line-availability.ts).
  await assertCartLinesStillSold(container as never, cart, { phase: "before-payment" })
  // Sizes of one shared pool add up to more than is in stock: refused while nothing is paid (src/lib/inventory/cart-pool-stock.ts).
  await assertCartPoolStock(container as never, cart, { phase: "before-payment" })
}

type Resolver = (req: MedusaRequest, query: Query) => Promise<{ cartId: string | null; provider: string | null }>

export function preMoneyGuard(resolver: Resolver) {
  return async function preMoneyGuardMiddleware(req: MedusaRequest, _res: MedusaResponse, next: MedusaNextFunction) {
    try {
      const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
      const { cartId, provider } = await resolver(req, query)
      if (cartId) {
        await assertCartPricedForPayment(req.scope as never, cartId, provider)
        // No second payment beside one at the main store. Not part of the function above: the hand-over to that store calls it too.
        await endHandOver(req.scope, cartId)
      }
    } catch (error) {
      return next(error)
    }
    return next()
  }
}

const body = (req: MedusaRequest) => (req.body ?? {}) as Record<string, unknown>

/** POST /store/payment-collections/:id/payment-sessions { provider_id } */
export const guardNewPaymentSession = preMoneyGuard(async (req, query) => {
  assertCryptoPaymentsEnabled(typeof body(req).provider_id === "string" ? body(req).provider_id as string : null)
  const { data } = await query.graph({ entity: "payment_collection", fields: ["id", "cart.id"], filters: { id: req.params.id } })
  const collection = data[0] as { cart?: { id?: string } | null } | undefined
  const provider = typeof body(req).provider_id === "string" ? (body(req).provider_id as string) : null
  return { cartId: collection?.cart?.id ?? null, provider }
})

/** POST /store/crypto/payment-sessions/:id/select (the session already exists and carries its own provider and amount) */
export const guardCryptoRequote = preMoneyGuard(async (req, query) => {
  assertCryptoPaymentsEnabled()
  const { data } = await query.graph({ entity: "payment_session", fields: ["id", "payment_collection.cart.id"], filters: { id: req.params.id } })
  const session = data[0] as { payment_collection?: { cart?: { id?: string } | null } | null } | undefined
  return { cartId: session?.payment_collection?.cart?.id ?? null, provider: null }
})

/** POST /store/octocart/review and /payment-session { cart_id }: the card is about to be priced. No Medusa session exists yet. */
export const guardOctoSwitchStart = preMoneyGuard(async (req) => {
  const id = body(req).cart_id
  return { cartId: typeof id === "string" ? id : null, provider: "pp_octopay_native" }
})
