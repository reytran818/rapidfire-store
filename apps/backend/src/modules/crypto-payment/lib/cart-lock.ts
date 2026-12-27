import type {
  MedusaNextFunction,
  MedusaRequest,
  MedusaResponse,
  MiddlewareRoute,
} from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { acceptanceWindow, CryptoSessionData } from "./session"

// While a crypto payment session on a cart holds a submitted or verified
// transaction, any change that alters the cart total (items, promotions,
// shipping, address/region) or replaces the payment session makes Medusa
// delete that session, and the payment would be stranded. These middlewares
// refuse such store requests until the cart is completed.
//
// src/api/middlewares.ts must list `cryptoCartLockRoutes` (see the bottom of
// this file) for the lock to apply.

export const CART_LOCKED_MESSAGE = "Your crypto payment is being confirmed; changes are locked."

type LockSession = {
  provider_id?: string | null
  status?: string | null
  data?: Record<string, unknown> | null
}

/**
 * True when the session's transaction may still pay the cart: it is verified,
 * mined with the exact amount (`tx`), or submitted but not mined yet while
 * the quote's stored deadline has not passed.
 */
export function sessionLocksCart(session: LockSession, now: number = Date.now()): boolean {
  if (!session.provider_id?.startsWith("pp_crypto_")) {
    return false
  }
  const data = (session.data ?? {}) as Partial<CryptoSessionData>
  if (data.verification || data.tx) {
    return true
  }
  if (!data.pending_tx) {
    return false
  }
  const window = data.chain && data.quoted_at ? acceptanceWindow(data as CryptoSessionData) : null
  // Without a readable deadline, stay locked: a payment may be on its way.
  return !window || now <= window.notAfter
}

export function cartIsLocked(
  cart: {
    completed_at?: Date | string | null
    payment_collection?: { payment_sessions?: LockSession[] | null } | null
  } | null | undefined,
  now: number = Date.now()
): boolean {
  if (!cart || cart.completed_at) {
    return false
  }
  return (cart.payment_collection?.payment_sessions ?? []).some((s) => sessionLocksCart(s, now))
}

const SESSION_FIELDS = ["provider_id", "status", "data"]

type Query = {
  graph(args: Record<string, unknown>): Promise<{ data: unknown[] }>
}

async function refuseIfLocked(
  req: MedusaRequest,
  load: (query: Query) => Promise<Parameters<typeof cartIsLocked>[0]>,
  next: MedusaNextFunction
) {
  try {
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
    if (cartIsLocked(await load(query))) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, CART_LOCKED_MESSAGE, "shopper_refusal")
    }
  } catch (error) {
    return next(error)
  }
  return next()
}

/** For store routes whose `:id` is a cart id. */
export async function cryptoCartLock(
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction
) {
  return refuseIfLocked(
    req,
    async (query) => {
      const { data } = await query.graph({
        entity: "cart",
        fields: [
          "id",
          "completed_at",
          ...SESSION_FIELDS.map((f) => `payment_collection.payment_sessions.${f}`),
        ],
        filters: { id: req.params.id },
      })
      return data[0] as Parameters<typeof cartIsLocked>[0]
    },
    next
  )
}

/** For POST /store/payment-collections/:id/payment-sessions (`:id` is a payment collection). */
export async function cryptoPaymentCollectionLock(
  req: MedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction
) {
  return refuseIfLocked(
    req,
    async (query) => {
      const { data } = await query.graph({
        entity: "payment_collection",
        fields: ["id", "cart.completed_at", ...SESSION_FIELDS.map((f) => `payment_sessions.${f}`)],
        filters: { id: req.params.id },
      })
      const collection = data[0] as
        | { cart?: { completed_at?: Date | string | null } | null; payment_sessions?: LockSession[] }
        | undefined
      if (!collection) {
        return null
      }
      return {
        completed_at: collection.cart?.completed_at ?? null,
        payment_collection: { payment_sessions: collection.payment_sessions ?? [] },
      }
    },
    next
  )
}

/**
 * Matcher entries for src/api/middlewares.ts (spread into `routes`). Uses
 * `methods`, so each one matches its exact path only (POST
 * /store/carts/:id/complete is NOT locked).
 */
export const cryptoCartLockRoutes: MiddlewareRoute[] = [
  { methods: ["POST"], matcher: "/store/carts/:id", middlewares: [cryptoCartLock] },
  { methods: ["POST"], matcher: "/store/carts/:id/line-items", middlewares: [cryptoCartLock] },
  {
    methods: ["POST", "DELETE"],
    matcher: "/store/carts/:id/line-items/:line_id",
    middlewares: [cryptoCartLock],
  },
  {
    methods: ["POST", "DELETE"],
    matcher: "/store/carts/:id/promotions",
    middlewares: [cryptoCartLock],
  },
  { methods: ["POST"], matcher: "/store/carts/:id/shipping-methods", middlewares: [cryptoCartLock] },
  { methods: ["POST"], matcher: "/store/carts/:id/taxes", middlewares: [cryptoCartLock] },
  { methods: ["POST"], matcher: "/store/carts/:id/customer", middlewares: [cryptoCartLock] },
  {
    methods: ["POST"],
    matcher: "/store/payment-collections/:id/payment-sessions",
    middlewares: [cryptoPaymentCollectionLock],
  },
]
