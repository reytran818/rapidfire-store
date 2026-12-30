import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { renderDeliveryUpdate } from "../../modules/email/templates/delivery-update"
import { renderDocument } from "../../modules/email/templates/layout"
import { loadEmailRuntimeConfig } from "../email/config"
import { recipientsFor } from "../email/recipients"
import { loadOrder } from "../email/order-emails"
import { isLegacyOrder } from "../email/order-view"
import { digest, sendEmail, type ResolverContainer } from "../email/send"
import { deliveryService, type DeliveryScope } from "./guard"
import { orderDelivery, PRE_FEATURE_DELIVERY_ATTENTION } from "./orders"
import { windowLabel } from "./windows"

export async function sendDeliveryShipment(
  scope: ResolverContainer,
  fulfillmentId: string,
): Promise<boolean> {
  const { data } = await (scope as DeliveryScope)
    .resolve(ContainerRegistrationKeys.QUERY)
    .graph({
      entity: "fulfillment",
      fields: ["id", "order.id"],
      filters: { id: fulfillmentId },
    })
  const orderId = data[0]?.order?.id
  if (!orderId) return false
  const hold = await orderDelivery(scope, orderId)
  if (!hold) return false
  const service = deliveryService(scope)
  const [existing] = await service.listDeliveryNotices(
    { source_key: fulfillmentId },
    { take: 1 },
  )
  const notice =
    existing ??
    (await service.createDeliveryNotices({
      order_id: orderId,
      kind: "out",
      start: hold.start,
      end: hold.end,
      eta: hold.eta,
      source_key: fulfillmentId,
    }))
  const order = await loadOrder(scope, orderId)
  if (!order || isLegacyOrder(order) || !order.email) return true
  const config = loadEmailRuntimeConfig()
  const eta = hold.eta
    ? new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Los_Angeles",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      }).format(new Date(hold.eta))
    : null
  const result = await sendEmail(
    scope,
    {
      to: order.email,
      template: "out-for-delivery",
      rendered: renderDeliveryUpdate(
        {
          displayId: String(order.display_id),
          kind: "out",
          window: windowLabel(hold.start, hold.end),
          eta,
        },
        {
          storefrontUrl: config.storefrontUrl,
          supportEmail: config.supportEmail,
          complianceFooter: config.complianceFooter,
        },
      ),
      idempotencyKey: `out-for-delivery:${fulfillmentId}`,
      trigger: "shipment.created",
      resource: { type: "order", id: orderId },
    },
    config,
  )
  if (result.status !== "failed")
    await service.updateDeliveryNotices({ id: notice.id, sent_at: new Date() })
  return true
}
export async function retryDeliveryNotices(scope: DeliveryScope) {
  const service = deliveryService(scope)
  const config = loadEmailRuntimeConfig()
  const brand = {
    storefrontUrl: config.storefrontUrl,
    supportEmail: config.supportEmail,
    complianceFooter: config.complianceFooter,
  }
  const notices = await service.listDeliveryNotices(
    { sent_at: null },
    { take: 50, order: { created_at: "ASC" } },
  )
  for (const notice of notices) {
    const order = await loadOrder(scope, notice.order_id)
    if (!order) continue
    if (!order.email || isLegacyOrder(order)) {
      await service.updateDeliveryNotices({
        id: notice.id,
        sent_at: new Date(),
      })
      continue
    }
    const out = notice.kind === "out"
    const eta = notice.eta
      ? new Intl.DateTimeFormat("en-US", {
          timeZone: "America/Los_Angeles",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        }).format(new Date(notice.eta))
      : null
    const result = await sendEmail(
      scope,
      {
        to: order.email,
        template: out ? "out-for-delivery" : "delivery-window-changed",
        rendered: renderDeliveryUpdate(
          {
            displayId: String(order.display_id),
            kind: notice.kind,
            window: windowLabel(notice.start, notice.end),
            eta,
          },
          brand,
        ),
        idempotencyKey: out
          ? `out-for-delivery:${notice.source_key}`
          : `delivery-window-changed:${notice.id}`,
        trigger: out ? "shipment.created" : "delivery.window-changed",
        resource: { type: "order", id: order.id },
      },
      config,
    )
    if (result.status !== "failed")
      await service.updateDeliveryNotices({
        id: notice.id,
        sent_at: new Date(),
      })
  }
  const attention = await service.listDeliveryHolds(
    { needs_attention: true, released_at: null },
    { take: 50, order: { updated_at: "DESC" } },
  )
  for (const hold of attention) {
    for (const to of recipientsFor(config, "action_needed"))
      await sendEmail(
        scope,
        {
          to,
          template: "delivery-staff-attention",
          rendered: renderDocument(
            {
              subject: "Paid delivery needs staff attention",
              preheader: "A recorded delivery promise needs review.",
              heading: "Delivery needs staff attention",
              blocks: [
                {
                  type: "p",
                  text: `Cart ${hold.cart_id}${hold.order_id ? `, order ${hold.order_id}` : ""}: ${hold.attention_reason ?? "Review the delivery promise"}.`,
                },
              ],
            },
            brand,
          ),
          idempotencyKey: `delivery-attention:${hold.id}:${digest(to, 10)}`,
          trigger: "delivery.staff-attention",
          resource: { type: "cart", id: hold.cart_id },
        },
        config,
      )
  }
  // A pre-feature payment can have no hold at all. Its binding is the durable
  // staff-attention record, so it must not depend on the scheduled-hold queue.
  const payments = await service.listDeliveryPayments(
    { needs_attention: true },
    { take: null, order: { id: "ASC" } },
  )
  for (const payment of payments) {
    for (const to of recipientsFor(config, "action_needed"))
      await sendEmail(
        scope,
        {
          to,
          template: "delivery-staff-attention",
          rendered: renderDocument(
            {
              subject: "Delivery needs staff attention",
              preheader: "An earlier payment attempt needs delivery review.",
              heading: "Delivery needs staff attention",
              blocks: [
                {
                  type: "p",
                  text: `Cart ${payment.cart_id}: ${PRE_FEATURE_DELIVERY_ATTENTION}.`,
                },
              ],
            },
            brand,
          ),
          idempotencyKey: `delivery-payment-attention:${payment.id}:${digest(to, 10)}`,
          trigger: "delivery.staff-attention",
          resource: { type: "cart", id: payment.cart_id },
        },
        config,
      )
  }
}
