// Stand-ins for the parts of Medusa 2.21.2 that decide what happens to a
// crypto payment when cart completion fails after authorization. Each method
// mirrors the core code it names (node_modules/@medusajs/payment/dist/services/
// payment-module.js and @medusajs/core-flows/dist/cart/workflows/complete-cart.js),
// calling the real provider where core calls it. Kept outside __tests__ so the
// integration:modules test glob does not run it as an (empty) suite.
import { MedusaError, PaymentSessionStatus } from "@medusajs/framework/utils"
import type {
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  CancelPaymentInput,
  CancelPaymentOutput,
  CapturePaymentInput,
  CapturePaymentOutput,
} from "@medusajs/framework/types"

export type ProviderLike = {
  authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput>
  cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput>
  capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput>
}

export type SessionRow = {
  id: string
  payment_collection_id: string
  status: string
  authorized_at: Date | null
  data: Record<string, unknown>
}

export type PaymentRow = {
  id: string
  payment_session_id: string
  payment_collection_id: string
  data: Record<string, unknown>
  canceled_at: Date | null
  captured_at: Date | null
  captures: number
}

export function paymentModuleDouble(provider: ProviderLike, now: () => Date = () => new Date()) {
  const sessions = new Map<string, SessionRow>()
  const payments = new Map<string, PaymentRow>()
  let seq = 0
  const paymentOfSession = (sessionId: string) =>
    [...payments.values()].find((p) => p.payment_session_id === sessionId) ?? null

  return {
    sessions,
    payments,
    paymentOfSession,

    addSession(row: Omit<SessionRow, "status" | "authorized_at">) {
      const session = { ...row, status: PaymentSessionStatus.PENDING as string, authorized_at: null }
      sessions.set(row.id, session)
      return session
    },

    /** PaymentModuleService.authorizePaymentSession (+ authorizePaymentSession_). */
    async authorizePaymentSession(id: string, context: Record<string, unknown> = {}): Promise<PaymentRow> {
      const session = sessions.get(id)
      if (!session) {
        throw new MedusaError(MedusaError.Types.NOT_FOUND, `PaymentSession with id: ${id} was not found`)
      }
      const existing = paymentOfSession(id)
      // "this method needs to be idempotent"
      if (existing && session.authorized_at) {
        return existing
      }
      const { data, status } = await provider.authorizePayment({
        data: session.data,
        context: { idempotency_key: session.id, ...context },
      } as AuthorizePaymentInput)
      if (status !== PaymentSessionStatus.AUTHORIZED && status !== PaymentSessionStatus.CAPTURED) {
        session.status = status
        session.data = (data ?? {}) as Record<string, unknown>
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          `Session: ${session.id} was not authorized with the provider.`
        )
      }
      session.data = (data ?? {}) as Record<string, unknown>
      session.status = PaymentSessionStatus.AUTHORIZED
      session.authorized_at = session.authorized_at ?? now()
      const payment: PaymentRow = {
        id: `pay_${++seq}`,
        payment_session_id: session.id,
        payment_collection_id: session.payment_collection_id,
        data: session.data,
        canceled_at: null,
        captured_at: null,
        captures: 0,
      }
      payments.set(payment.id, payment)
      return payment
    },

    /** PaymentModuleService.cancelPayment: the provider first, then canceled_at. */
    async cancelPayment(paymentId: string): Promise<PaymentRow> {
      const payment = payments.get(paymentId)!
      const { data } = await provider.cancelPayment({
        data: payment.data,
        context: { idempotency_key: payment.id },
      } as CancelPaymentInput)
      payment.canceled_at = now()
      payment.data = (data ?? {}) as Record<string, unknown>
      return payment
    },

    /** PaymentModuleService.capturePayment (capturePayment_ refuses a canceled payment). */
    async capturePayment(paymentId: string): Promise<PaymentRow> {
      const payment = payments.get(paymentId)!
      if (payment.canceled_at) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, `The payment: ${payment.id} has been canceled.`)
      }
      if (payment.captured_at) {
        return payment
      }
      const { data } = await provider.capturePayment({
        data: payment.data,
        context: { idempotency_key: `capt_${payment.id}` },
      } as CapturePaymentInput)
      payment.data = (data ?? {}) as Record<string, unknown>
      payment.captures++
      payment.captured_at = now()
      return payment
    },
  }
}

export type PaymentModuleDouble = ReturnType<typeof paymentModuleDouble>

/** The locking module as acquireLockStep uses it: one holder per key, others wait. */
export function keyedLock() {
  const tails = new Map<string, Promise<void>>()
  return {
    async acquire(key: string): Promise<() => void> {
      const previous = tails.get(key) ?? Promise.resolve()
      let release!: () => void
      const mine = new Promise<void>((resolve) => (release = resolve))
      tails.set(key, previous.then(() => mine))
      await previous
      return release
    },
  }
}

export type CartRow = { id: string; payment_collection_id: string; completed_at: Date | null }
export type OrderRow = { id: string; cart_id: string; payment_collection_id: string }

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

/**
 * completeCartWorkflow, reduced to the steps that matter here, in core order:
 * acquireLockStep(cart id) -> order_cart query (an existing order is returned
 * as is) -> validateCartPaymentsStep picks the session -> createOrdersStep,
 * links, updateCartsStep(completed_at) -> authorizePaymentSessionStep -> the
 * steps after it (addOrderTransactionStep, orderCreated hook, releaseLockStep),
 * which `failAfterAuthorize` makes fail. On failure the compensations run in
 * reverse: the authorize step's compensation calls paymentModule.cancelPayment
 * and only logs an error, then the order, links and completed_at are undone.
 */
export function completeCartDouble(args: {
  payments: PaymentModuleDouble
  carts: Map<string, CartRow>
  sessionOf: (cart: CartRow) => string
  lock?: ReturnType<typeof keyedLock> | null
  failAfterAuthorize?: () => boolean
  log?: (message: string) => void
}) {
  const orders = new Map<string, OrderRow>()
  let seq = 0
  const orderOfCart = (cartId: string) => [...orders.values()].find((o) => o.cart_id === cartId) ?? null

  async function complete(cartId: string): Promise<string> {
    const release = args.lock ? await args.lock.acquire(cartId) : () => undefined
    try {
      const existing = orderOfCart(cartId)
      if (existing) {
        return existing.id
      }
      const cart = args.carts.get(cartId)!
      const sessionId = args.sessionOf(cart)
      // Steps before the order exists take time (queries, validation, hooks).
      await tick()
      const order: OrderRow = {
        id: `order_${++seq}`,
        cart_id: cartId,
        payment_collection_id: cart.payment_collection_id,
      }
      orders.set(order.id, order)
      cart.completed_at = new Date()
      let payment: PaymentRow | null = null
      try {
        payment = await args.payments.authorizePaymentSession(sessionId, {})
        if (args.failAfterAuthorize?.()) {
          throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "addOrderTransactionStep failed")
        }
      } catch (error) {
        if (payment) {
          try {
            await args.payments.cancelPayment(payment.id)
          } catch (e) {
            args.log?.(`Error was thrown trying to cancel payment - ${payment.id} - ${e}`)
          }
        }
        orders.delete(order.id)
        cart.completed_at = null
        throw error
      }
      return order.id
    } finally {
      release()
    }
  }

  return { orders, orderOfCart, complete }
}
