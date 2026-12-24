import type { ILockingModule, IOrderModuleService, MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { isCashAppProviderId } from "../../modules/cashapp-payment/lib/session"

/** Cancellation and refunds take the native order lock, then the boundary shared by every capture writer. */
export async function withOrderPaymentLocks<T>(
  container: MedusaContainer,
  orderId: string,
  work: (paymentIds: string[]) => Promise<T>
): Promise<T> {
  const locking = container.resolve<ILockingModule>(Modules.LOCKING)
  return locking.execute(orderId, () => locking.execute(`order-payment:${orderId}`, async () => {
    // Discover identities only after acquiring the order lock. Money facts are re-read inside all locks.
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data: orders } = await query.graph({
      entity: "order",
      fields: ["id", "payment_collections.payments.id", "payment_collections.payments.provider_id"],
      filters: { id: orderId },
    })
    if (!orders[0]) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Order not found")
    const payments = (orders[0].payment_collections ?? []).flatMap((collection) =>
      (collection?.payments ?? []).flatMap((payment) => payment ? [payment] : [])
    )
    const paymentIds = [...new Set<string>(payments.map((payment) => payment.id))]
    const keys = [...new Set<string>(payments.flatMap((payment) =>
      isCashAppProviderId(payment.provider_id) ? [`cashapp-payment:${payment.id}`] : []
    ))].sort()
    if (!keys.length) return work(paymentIds)
    return locking.execute(keys, () => work(paymentIds), { timeout: 15, expire: 120 })
  }, { timeout: 15, expire: 120 }), { timeout: 10, expire: 120 })
}

/** Resolve the immutable order link, then re-read canceled state while holding the cancellation boundary. */
export async function withPaymentCaptureLock<T>(
  container: MedusaContainer,
  paymentId: string,
  work: () => Promise<T>,
  allowCapturedRepair = false
): Promise<T> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const load = async () => {
    const { data } = await query.graph({ entity: "payment", fields: ["id", "captured_at", "payment_collection.order.id"], filters: { id: paymentId } })
    return data[0]
  }
  const payment = await load()
  const orderId = payment?.payment_collection?.order?.id
  if (!orderId) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Payment order not found")
  const locking = container.resolve<ILockingModule>(Modules.LOCKING)
  return locking.execute(`order-payment:${orderId}`, async () => {
    const current = await load()
    if (current?.payment_collection?.order?.id !== orderId) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Payment order changed; try again")
    }
    const order = await container.resolve<IOrderModuleService>(Modules.ORDER).retrieveOrder(orderId, { select: ["id", "status"] })
    if (order.status === "canceled" && !(allowCapturedRepair && current.captured_at)) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Cannot capture payment on a canceled order")
    }
    return work()
  }, { timeout: 15, expire: 120 })
}

/** Core collection Mark as paid creates its payment inside the handler, so fence the collection's order first. */
export async function withPaymentCollectionCaptureLock<T>(container: MedusaContainer, collectionId: string, work: () => Promise<T>): Promise<T> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({ entity: "payment_collection", fields: ["id", "order.id"], filters: { id: collectionId } })
  const orderId = data[0]?.order?.id
  if (!orderId) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Payment order not found")
  return withOrderPaymentLocks(container, orderId, async () => {
    const order = await container.resolve<IOrderModuleService>(Modules.ORDER).retrieveOrder(orderId, { select: ["id", "status"] })
    if (order.status === "canceled") throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Cannot capture payment on a canceled order")
    return work()
  })
}
