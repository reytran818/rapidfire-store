import { authenticate, type MedusaNextFunction, type MedusaRequest, type MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { assertIngestionAllowed, recordKey } from "./erasure-state"
import { LOCK_LEASE_SECONDS } from "./writer-guard"
import type { ILockingModule } from "@medusajs/framework/types"

export async function blockErasedCustomer(req: MedusaRequest, _res: MedusaResponse, next: MedusaNextFunction) {
  const auth = (req as MedusaRequest & { auth_context?: { actor_type?: string; actor_id?: string } }).auth_context
  if (auth?.actor_type !== "customer" || !auth.actor_id) return next()
  try {
    const service = req.scope.resolve("emailLifecycle") as { listEmailSuppressions(filters: Record<string, unknown>, config: Record<string, unknown>): Promise<unknown[]> }
    const rows = await service.listEmailSuppressions({ $or: [{ email: recordKey(auth.actor_id) }, { source: `data-request:${auth.actor_id}` }] }, { take: 1, withDeleted: true })
    if (rows.length) return next(new MedusaError(MedusaError.Types.UNAUTHORIZED, "This customer account has been removed"))
    return next()
  } catch {
    return next(new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Customer account status unavailable"))
  }
}

/** The address as the router reads it: any sign can come percent-encoded, and capital letters make no difference. */
function pathOf(req: MedusaRequest): string {
  const path = (req.originalUrl ?? req.url ?? "").split("?")[0]
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

// Three requests pay for a cart that their address does not name. None may run beside another, nor beside the order of the same cart: the
// hand-over to the main store and a new payment collection have the cart in their body, and a new payment here belongs to the cart
// through its collection.
async function cartPathOf(req: MedusaRequest, path: string): Promise<string> {
  if (/^\/store\/(forward-checkout|payment-collections)\/?$/i.test(path)) return `/store/carts/${(req.body as { cart_id?: unknown } | undefined)?.cart_id}`
  const collection = path.match(/^\/store\/payment-collections\/([A-Za-z0-9_]+)\/payment-sessions\/?$/i)?.[1]
  if (!collection) return path
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as { graph(args: Record<string, unknown>): Promise<{ data: Array<{ cart?: { id?: string } | null }> }> }
  const { data } = await query.graph({ entity: "payment_collection", fields: ["id", "cart.id"], filters: { id: collection } })
  return `/store/carts/${data[0]?.cart?.id}`
}

// How the payment at the main store stands. Its answer can take seconds, and what the plugin writes down then names a cart and a
// purchase, no person: so nothing else of this customer waits for it, just as nothing of a guest does. An erased customer still gets no answer.
const asksMainStore = (path: string): boolean => /^\/store\/forward-checkout\/status\/?$/i.test(path)

/**
 * Is this the cart of another account? A sign-in that ran out leaves its cart in the browser, and the next person who signs in there must
 * not get it, with the address in it: Medusa's own transfer route moves any cart to whoever asks. The cart of a guest is not refused.
 */
async function ofAnotherAccount(req: MedusaRequest, cartId: string, actorId: string): Promise<boolean> {
  const carts = req.scope.resolve(Modules.CART) as { listCarts(filters: unknown, config: unknown): Promise<Array<{ customer_id?: string | null }>> }
  const owner = (await carts.listCarts({ id: cartId }, { take: 1, select: ["id", "customer_id"] }))[0]?.customer_id
  if (!owner || owner === actorId) return false
  const customers = req.scope.resolve(Modules.CUSTOMER) as { listCustomers(filters: unknown, config: unknown): Promise<unknown[]> }
  return (await customers.listCustomers({ id: owner, has_account: true }, { take: 1, select: ["id"], withDeleted: true })).length > 0
}

// Store requests and erasure share customer/cart keys (per subject, never one global key). Wait for the handler to end before releasing the lock, so a
// request admitted just before a tombstone cannot restore personal fields after the erasure has completed.
export async function serialiseCustomerRequest(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  const auth = (req as MedusaRequest & { auth_context?: { actor_type?: string; actor_id?: string } }).auth_context
  const actorId = auth?.actor_type === "customer" ? auth.actor_id : undefined
  let customerId = actorId
  const path = pathOf(req)
  const keys: string[] = []
  let handedOff = false
  let acquired = false
  try {
    const cartId = (await cartPathOf(req, path)).match(/^\/store\/carts\/(cart_[A-Za-z0-9]+)(?:\/|$)/i)?.[1]
    if (cartId) keys.push(`cart-data:${cartId}`)
    if (cartId && !customerId) {
      try {
        const cart = await (req.scope.resolve(Modules.CART) as { retrieveCart(id: string, config: unknown): Promise<{ customer_id?: string }> }).retrieveCart(cartId, { select: ["id", "customer_id"] })
        customerId = cart.customer_id
      } catch (error) {
        // Only the owner lookup itself, and only the module's NOT_FOUND type (never message text): a deleted cart and an
        // id that never existed get the same plain 404. No lock, no handler. Every other failure stays fail closed below.
        if (error instanceof MedusaError && error.type === MedusaError.Types.NOT_FOUND) {
          handedOff = true
          return next(new MedusaError(MedusaError.Types.NOT_FOUND, "Cart not found"))
        }
        throw error
      }
    }
    if (customerId && !asksMainStore(path)) keys.push(`customer-data:${customerId}`)
    // Even guest writers may supply a verified application address or a report target.
    // Their module mutations take the data writer boundary themselves; unscoped read handlers need no response lock.
    if (!keys.length && ["GET", "HEAD", "OPTIONS"].includes(req.method)) return next()
    const admit = async () => {
      // Guest tracking uses atomic SQL upserts. The same boundary guards its visitor/order ids too.
      if (req.body && typeof req.body === "object") {
        // Module guards check submitted emails. This middleware only guards identifiers for SQL
        // tracking paths, so a public application never reveals email-suppression membership.
        const body = req.body as Record<string, unknown>
        await assertIngestionAllowed(req.scope, Object.fromEntries(["id", "customer_id", "order_id", "cart_id", "affiliate_id", "target_id", "visitor_id"].map((field) => [field, body[field]])))
        for (const raw of [body.visitor_id, body.vid]) {
          const visitor = typeof raw === "string" ? raw.replace(/^vis_/, "") : ""
          if (/^[a-f0-9]{32}$/.test(visitor)) await assertIngestionAllowed(req.scope, { visitor_id: `vis_${visitor}` })
        }
        const events = (req.body as { events?: unknown }).events
        if (Array.isArray(events)) for (const event of events) if (event && typeof event === "object") await assertIngestionAllowed(req.scope, event)
      }
      if (customerId) {
        const erased = await (req.scope.resolve("emailLifecycle") as { listEmailSuppressions(filters: unknown, config: unknown): Promise<unknown[]> }).listEmailSuppressions({ $or: [{ email: recordKey(customerId) }, { source: `data-request:${customerId}` }] }, { take: 1, withDeleted: true })
        if (erased.length) { handedOff = true; return next(new MedusaError(MedusaError.Types.UNAUTHORIZED, "This customer account has been removed")) }
      }
      // Under the cart's lock, so that no other request changes the owner in between. The same answer as for a cart that does not exist.
      if (cartId && actorId && (await ofAnotherAccount(req, cartId, actorId))) {
        handedOff = true
        return next(new MedusaError(MedusaError.Types.NOT_FOUND, "Cart not found"))
      }
      handedOff = true
      next()
    }
    // A body-carrying write with no cart or customer (a beacon, an application) has no subject to fence:
    // it takes no lock here. Its module writes take the shared writer boundary one write at a time.
    if (!keys.length) return await admit()
    const lock = req.scope.resolve(Modules.LOCKING) as ILockingModule
    // Only the per-subject keys are held until the response ends. The global "data-requests" key is NOT taken
    // here: it is an exclusive mutex, so holding it per request would serialise every shopper. Lock order is
    // subject keys (customer-data, cart-data), then the global writer boundary, then recipient/record keys.
    await lock.execute(keys.sort(), async () => {
      acquired = true
      await new Promise<void>((resolve) => {
        const originalEnd = res.end
        const done = () => {
          clearTimeout(timer)
          res.removeListener("finish", done)
          if (typeof originalEnd === "function") res.end = originalEnd
          resolve()
        }
        // A disconnect leaves the handler running. Keep the lock until its eventual end(), or for
        // 15 minutes if an aborted handler never ends a response.
        const timer = setTimeout(done, 900_000)
        if (typeof originalEnd === "function") {
          res.end = ((...args: any[]) => {
            try { return (originalEnd as (...args: any[]) => any).apply(res, args) }
            finally { if (res.destroyed) done() }
          }) as typeof res.end
        }
        res.once("finish", done)
        admit().catch(() => { done(); if (!handedOff) next(new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Customer account status unavailable")) })
      })
    }, { timeout: 10, expire: LOCK_LEASE_SECONDS })
  } catch (error) {
    // next() may itself have thrown synchronously: never call it a second time.
    if (handedOff) return
    // Another request on the same cart or customer still holds the keys after the full wait (three taps on Place order,
    // a retry while completion runs). Answer the same retryable 409 Medusa's own cart lock gives, never an account claim.
    if (!acquired && isLockWaitTimeout(error)) {
      return next(new MedusaError(MedusaError.Types.CONFLICT, "Another request for this cart or account is still running. Please try again in a moment."))
    }
    return next(new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Customer account status unavailable"))
  }
}

// The installed providers reject a wait that runs out with this fixed text (in-memory and Postgres a plain Error, Redis a
// CONFLICT MedusaError). Any other failure (provider unreachable, cart read failed) stays a fail-closed 500.
const LOCK_WAIT_TIMEOUT = "Timed-out acquiring lock."
function isLockWaitTimeout(error: unknown): boolean {
  return error instanceof Error && error.message === LOCK_WAIT_TIMEOUT
}

export const dataRequestStoreRoutes = [{
  matcher: "/store/*",
  middlewares: [authenticate("customer", ["session", "bearer"], { allowUnauthenticated: true, allowUnregistered: true }), serialiseCustomerRequest],
}]
