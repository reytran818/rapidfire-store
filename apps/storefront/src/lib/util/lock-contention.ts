/**
 * The one answer that means "the cart lock was busy", exactly as it reaches the storefront: Medusa's collection
 * workflow takes the cart lock with a 2 s wait (@medusajs/core-flows dist/cart/workflows/create-payment-collection-for-cart.js:63-67),
 * the Redis lock gives up with MedusaError CONFLICT "Timed-out acquiring lock." (@medusajs/locking-redis
 * dist/services/redis-lock.js:299), and the framework error handler sends every CONFLICT as 409 with this fixed text
 * (@medusajs/framework dist/http/middlewares/error-handler.js:51-55). The js-sdk FetchError keeps only status and message.
 */
const LOCK_CONTENTION_MESSAGE =
  "The request conflicted with another request. You may retry the request with the provided Idempotency-Key."

/**
 * True only for that 409 with that exact text. A refusal is never one, whatever its wording ("Cart is locked",
 * the crypto cart lock "Your crypto payment is being confirmed; changes are locked."), nor is any other 409, a 5xx or
 * a network failure. Without Redis locking (in-memory lock) a lock timeout is a generic 500 and does not count.
 */
export function isLockContention(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  // message-ok: only compared with Medusa's fixed contention text, never shown
  const message = error instanceof Error ? error.message : ""
  return status === 409 && message === LOCK_CONTENTION_MESSAGE
}
