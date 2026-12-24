import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig } from "./config"
import { retryPlan, trackingResendContext } from "./log"
import { handleOrderCanceled, handleOrderPlaced, handlePaymentCaptured, handleShipmentCreated } from "./order-emails"
import { type ResolverContainer } from "./send"
import { handleDeliveryCreated, handlePaymentRefunded } from "./status-emails"
import { handleCustomerCreated } from "./welcome"

// "Retry" in the admin Email log: replays the handler that made the failed email. Every handler sends through
// sendEmail with a stable idempotency key, so a replay sends only what has not succeeded (sendEmail first moves
// a failed row off its key, so the new attempt is a normal one) and never repeats an email that already went out.
// The body is NOT stored (only the subject), so the email is re-rendered from current data.

type QueryLike = { graph: (args: Record<string, unknown>) => Promise<{ data: Array<Record<string, any>> }> }
type NotificationModule = {
  retrieveNotification: (id: string, config?: Record<string, unknown>) => Promise<Record<string, any>>
  listNotifications: (filters: Record<string, unknown>, config?: Record<string, unknown>) => Promise<Array<Record<string, any>>>
}

export type RetryOutcome =
  | { ok: true; status: "sent" | "failed" | "skipped"; note?: string }
  | { ok: false; reason: "not_found" | "not_failed" | "not_retryable"; note?: string }

async function orderChildren(query: QueryLike, orderId: string, kind: "payments" | "fulfillments"): Promise<string[]> {
  if (kind === "payments") {
    const { data } = await query.graph({
      entity: "order",
      fields: ["id", "payment_collections.payments.id"],
      filters: { id: orderId },
    })
    return (data[0]?.payment_collections ?? []).flatMap((c: any) => (c?.payments ?? []).map((p: any) => p.id))
  }
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "fulfillments.id"],
    filters: { id: orderId },
  })
  return (data[0]?.fulfillments ?? []).map((f: any) => f.id)
}

export async function retryNotification(
  container: ResolverContainer,
  notificationId: string,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<RetryOutcome> {
  const notifications = container.resolve(Modules.NOTIFICATION) as NotificationModule
  let row: Record<string, any>
  try {
    row = await notifications.retrieveNotification(notificationId)
  } catch {
    return { ok: false, reason: "not_found" }
  }
  if (row.status !== "failure") {
    return { ok: false, reason: "not_failed" }
  }
  const plan = retryPlan(row)
  if (!plan.retryable) {
    return { ok: false, reason: "not_retryable", note: plan.note ?? undefined }
  }
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryLike
  const resourceId = String(row.resource_id)
  const trackingResend = trackingResendContext(row)
  switch (row.trigger_type) {
    case "order.placed":
      await handleOrderPlaced(container, resourceId, config)
      break
    case "order.canceled":
      await handleOrderCanceled(container, resourceId, config)
      break
    case "payment.captured":
      for (const id of await orderChildren(query, resourceId, "payments")) {
        await handlePaymentCaptured(container, id, config)
      }
      break
    case "payment.refunded":
      for (const id of await orderChildren(query, resourceId, "payments")) {
        await handlePaymentRefunded(container, id, config)
      }
      break
    case "shipment.created":
      if (trackingResend) {
        await handleShipmentCreated(container, { id: trackingResend.fulfillmentId }, config, {
          idempotencySuffix: trackingResend.trackingNumber,
          expectedOrderId: resourceId,
        })
        break
      }
      for (const id of await orderChildren(query, resourceId, "fulfillments")) {
        await handleShipmentCreated(container, { id }, config)
      }
      break
    case "delivery.created":
      for (const id of await orderChildren(query, resourceId, "fulfillments")) {
        await handleDeliveryCreated(container, { id }, config)
      }
      break
    case "customer.created":
      await handleCustomerCreated(container, resourceId, config, Date.now(), { skipAgeCheck: true })
      break
    default:
      return { ok: false, reason: "not_retryable" }
  }

  // Report what the replay did to this email's key.
  const key: string | undefined = row.idempotency_key
  if (!key) {
    return { ok: true, status: "skipped" }
  }
  const [after] = await notifications.listNotifications({ idempotency_key: key }, { select: ["id", "status"], take: 1 })
  if (!after) {
    return { ok: true, status: "skipped", note: "Nothing was sent (the order or recipient is no longer eligible)" }
  }
  return { ok: true, status: after.status === "success" ? "sent" : "failed" }
}
