import type { IOrderModuleService } from "@medusajs/framework/types"
import { orderDeliveryView } from "../delivery/orders"
import { sendDeliveryShipment } from "../delivery/emails"
import { ChangeActionType, ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  type Brand,
  ORDER_CANCELLED_TEMPLATE,
  ORDER_CONFIRMATION_TEMPLATE,
  ORDER_SHIPPED_TEMPLATE,
  PAYMENT_RECEIVED_TEMPLATE,
  renderTemplate,
  STAFF_ALERT_DIGEST_TEMPLATE,
  STAFF_NEW_ORDER_TEMPLATE,
} from "../../modules/email/templates"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig } from "./config"
import { recipientsFor } from "./recipients"
import { adminOrderUrl } from "./links"
import { formatMoney, toNumber } from "./money"
import {
  buildOrderView,
  describePayment,
  isLegacyOrder,
  ORDER_EMAIL_FIELDS,
  paymentMethodLabel,
  type RawOrder,
} from "./order-view"
import { digest, guarded, type ResolverContainer, sendEmail } from "./send"
import { resolveTracking } from "../tracking/carriers"
import { HOUR_MS, hourBucket, overHourlyLimit, THROTTLES } from "./throttle"

type Logger = { info(m: string): void; warn(m: string): void; error(m: string): void }
type QueryLike = {
  graph: (args: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{
    data: Array<Record<string, any>>
  }>
}

/** A payment captured this soon after the order was placed is covered by the confirmation. */
export const IMMEDIATE_CAPTURE_WINDOW_MS = 10 * 60_000

/** Marker the Convex order importer puts on the captures and refunds it records. */
export const IMPORT_ACTOR = "convex-import"

function loggerOf(container: ResolverContainer): Logger {
  try {
    return container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  } catch {
    return console
  }
}

function brandOf(config: EmailRuntimeConfig): Brand {
  return {
    storefrontUrl: config.storefrontUrl,
    complianceFooter: config.complianceFooter,
    supportEmail: config.supportEmail,
  }
}

export async function loadOrder(
  container: ResolverContainer,
  orderId: string,
  extraFields: string[] = []
): Promise<RawOrder | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as QueryLike
  const { data } = await query.graph({
    entity: "order",
    fields: [...ORDER_EMAIL_FIELDS, ...extraFields],
    filters: { id: orderId },
  })
  const order = (data[0] as RawOrder | undefined) ?? null
  if (order) {
    const delivery = await orderDeliveryView(container, orderId)
    if (delivery) order.delivery_window = delivery.label
    else delete order.delivery_window
  }
  return order
}

function customerName(order: RawOrder): string | null {
  const a = order.shipping_address
  const full = [a?.first_name, a?.last_name].filter(Boolean).join(" ").trim()
  return full || order.customer?.first_name || null
}

/** order.placed: customer confirmation + one staff alert per STAFF_ALERT_EMAILS recipient. */
export async function handleOrderPlaced(
  container: ResolverContainer,
  orderId: string,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<void> {
  await guarded(container, "order.placed", async () => {
    const logger = loggerOf(container)
    const order = await loadOrder(container, orderId)
    if (!order) {
      logger.warn(`[email] order.placed: order ${orderId} not found`)
      return
    }
    if (isLegacyOrder(order)) {
      logger.info(`[email] order.placed: ${orderId} is an imported order, no email`)
      return
    }
    const view = buildOrderView(order, config)
    const brand = brandOf(config)
    // Placing an unpaid Cash App order costs nothing, so its emails are the only
    // order emails that are rate limited. Paid orders are never throttled.
    const unpaidCashApp = view.payment.instructions?.kind === "cashapp" && !view.payment.paid

    if (order.email) {
      const limited = unpaidCashApp
        ? await overHourlyLimit(container, {
            to: order.email,
            templates: [ORDER_CONFIRMATION_TEMPLATE],
            limit: THROTTLES.unpaidOrderConfirmationPerRecipient,
          })
        : { over: false, count: 0 }
      if (limited.over) {
        logger.warn(
          `[email] throttled: order confirmation for unpaid Cash App order ${order.id} not sent ` +
            `(recipient already got ${limited.count} confirmations in the last hour)`
        )
      } else {
        await sendEmail(
          container,
          {
            to: order.email,
            template: ORDER_CONFIRMATION_TEMPLATE,
            rendered: renderTemplate({ template: ORDER_CONFIRMATION_TEMPLATE, data: view }, brand),
            idempotencyKey: `${ORDER_CONFIRMATION_TEMPLATE}:${order.id}`,
            trigger: "order.placed",
            resource: { type: "order", id: order.id },
          },
          config
        )
      }
    }

    if (!recipientsFor(config, "new_order").length) {
      logger.warn("[email] STAFF_ALERT_EMAILS is empty: no new-order alert sent")
      return
    }
    const staffRendered = renderTemplate(
      {
        template: STAFF_NEW_ORDER_TEMPLATE,
        data: {
          displayId: view.displayId,
          total: view.total,
          itemCount: view.items.reduce((sum, i) => sum + i.quantity, 0),
          customerName: customerName(order),
          customerEmail: order.email ?? null,
          shipTo: [order.shipping_address?.city, order.shipping_address?.province].filter(Boolean).join(", ") || null,
          paymentLabel: view.payment.methodLabel,
          paid: view.payment.paid,
          adminUrl: adminOrderUrl(config, order.id),
        },
      },
      brand
    )
    for (const recipient of recipientsFor(config, "new_order")) {
      if (unpaidCashApp) {
        const limited = await overHourlyLimit(container, {
          to: recipient,
          templates: [STAFF_NEW_ORDER_TEMPLATE],
          limit: THROTTLES.staffNewOrderPerRecipient,
        })
        if (limited.over) {
          // One digest line per hour instead of the flood.
          const now = Date.now()
          await sendEmail(
            container,
            {
              to: recipient,
              template: STAFF_ALERT_DIGEST_TEMPLATE,
              rendered: renderTemplate(
                {
                  template: STAFF_ALERT_DIGEST_TEMPLATE,
                  data: {
                    sentInWindow: limited.count,
                    limit: THROTTLES.staffNewOrderPerRecipient,
                    windowMinutes: HOUR_MS / 60_000,
                    adminUrl: `${config.backendUrl}/app/orders`,
                  },
                },
                brand
              ),
              idempotencyKey: `${STAFF_ALERT_DIGEST_TEMPLATE}:${hourBucket(now)}:${digest(recipient, 10)}`,
              trigger: "order.placed",
              resource: { type: "order", id: order.id },
            },
            config
          )
          logger.warn(`[email] throttled: staff new-order alert for unpaid Cash App order ${order.id} paused this hour`)
          continue
        }
      }
      await sendEmail(
        container,
        {
          to: recipient,
          template: STAFF_NEW_ORDER_TEMPLATE,
          rendered: staffRendered,
          idempotencyKey: `${STAFF_NEW_ORDER_TEMPLATE}:${order.id}:${digest(recipient, 10)}`,
          trigger: "order.placed",
          resource: { type: "order", id: order.id },
        },
        config
      )
    }
  })
}

/** order.canceled: tell the customer. */
export async function handleOrderCanceled(
  container: ResolverContainer,
  orderId: string,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<void> {
  await guarded(container, "order.canceled", async () => {
    const order = await loadOrder(container, orderId)
    if (!order || isLegacyOrder(order) || !order.email) {
      return
    }
    await sendEmail(
      container,
      {
        to: order.email,
        template: ORDER_CANCELLED_TEMPLATE,
        rendered: renderTemplate(
          { template: ORDER_CANCELLED_TEMPLATE, data: buildOrderView(order, config) },
          brandOf(config)
        ),
        idempotencyKey: `${ORDER_CANCELLED_TEMPLATE}:${order.id}`,
        trigger: "order.canceled",
        resource: { type: "order", id: order.id },
      },
      config
    )
  })
}

/**
 * payment.captured: "payment received". Sent only for payments confirmed AFTER checkout
 * (Cash App marked paid by staff, a delayed capture). A capture within 10 minutes of the
 * order is already stated by the confirmation email. Imported payments are skipped.
 */
export async function handlePaymentCaptured(
  container: ResolverContainer,
  paymentId: string,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<void> {
  await guarded(container, "payment.captured", async () => {
    const logger = loggerOf(container)
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as QueryLike
    const { data } = await query.graph({
      entity: "payment",
      fields: [
        "id",
        "amount",
        "currency_code",
        "provider_id",
        "captured_at",
        // Who recorded each capture (payments have no captured_by column).
        "captures.created_by",
        "payment_collection.order.id",
      ],
      filters: { id: paymentId },
    })
    const payment = data[0]
    const orderId: string | undefined = payment?.payment_collection?.order?.id
    if (!payment || !orderId) {
      logger.info(`[email] payment.captured: payment ${paymentId} is not attached to an order`)
      return
    }
    const captures = (payment.captures ?? []) as Array<{ created_by?: string | null } | null>
    if (captures.some((c) => c?.created_by === IMPORT_ACTOR)) {
      return
    }
    const order = await loadOrder(container, orderId)
    if (!order || isLegacyOrder(order) || !order.email) {
      return
    }
    const placed = Date.parse(String(order.created_at))
    const captured = payment.captured_at ? Date.parse(String(payment.captured_at)) : Date.now()
    if (Number.isFinite(placed) && Number.isFinite(captured) && captured - placed < IMMEDIATE_CAPTURE_WINDOW_MS) {
      logger.info(`[email] payment.captured: ${paymentId} was captured at checkout, covered by the confirmation`)
      return
    }
    const view = buildOrderView(order, config)
    const currency = payment.currency_code ?? order.currency_code
    const amount = toNumber(payment.amount) > 0 ? formatMoney(payment.amount, currency) : view.total
    await sendEmail(
      container,
      {
        to: order.email,
        template: PAYMENT_RECEIVED_TEMPLATE,
        rendered: renderTemplate(
          {
            template: PAYMENT_RECEIVED_TEMPLATE,
            data: {
              order: view,
              amount,
              methodLabel: paymentMethodLabel(payment.provider_id) ?? describePayment(order).methodLabel,
            },
          },
          brandOf(config)
        ),
        idempotencyKey: `${PAYMENT_RECEIVED_TEMPLATE}:${paymentId}`,
        trigger: "payment.captured",
        resource: { type: "order", id: order.id },
      },
      config
    )
  })
}

export type ShipmentEmailOutcome = "sent" | "skipped" | "failed"

type ShipmentItem = { line_item_id?: string | null; quantity?: unknown }
type FulfilledAction = { details?: { reference_id?: string; quantity?: unknown } | null }

/** Applied FULFILL_ITEM actions retain purchased units even after inventory kit factors change. */
function shipmentContents(order: RawOrder, items: ShipmentItem[], actions: FulfilledAction[]) {
  const orderItems = (order.items ?? []).filter((item): item is NonNullable<typeof item> => Boolean(item))
  const byId = new Map(orderItems.map((item) => [item.id, item]))
  const lineIds = new Set<string>()
  for (const item of items) {
    const quantity = toNumber(item.quantity)
    if (!item.line_item_id || !byId.has(item.line_item_id) || quantity <= 0) return null
    lineIds.add(item.line_item_id)
  }
  if (!lineIds.size) return null
  const quantities = new Map<string, number>()
  for (const action of actions) {
    const id = action.details?.reference_id
    const quantity = toNumber(action.details?.quantity)
    if (!id || !lineIds.has(id) || quantities.has(id) || !Number.isFinite(quantity) || quantity <= 0) return null
    quantities.set(id, quantity)
  }
  if (quantities.size !== lineIds.size) return null

  const shipped: NonNullable<RawOrder["items"]> = []
  let partial = quantities.size !== orderItems.length
  for (const [id, shippedQuantity] of quantities) {
    const item = byId.get(id)!
    const orderedQuantity = toNumber(item.detail?.quantity ?? item.quantity)
    if (!Number.isFinite(orderedQuantity) || shippedQuantity > orderedQuantity) return null
    partial ||= shippedQuantity < orderedQuantity
    shipped.push({ ...item, quantity: shippedQuantity })
  }
  return { order: { ...order, items: shipped }, partial }
}

/** What one fulfilment holds, from the applied order actions; null when it cannot be matched with certainty. */
export async function fulfilmentContents(container: ResolverContainer, order: RawOrder, fulfillment: { id: string; items?: ShipmentItem[] | null }) {
  const orderService = container.resolve(Modules.ORDER) as IOrderModuleService
  const actions = await orderService.listOrderChangeActions(
    { reference: Modules.FULFILLMENT, reference_id: fulfillment.id },
    { select: ["details", "order_id", "action", "applied"], take: null }
  )
  // Medusa 2.21.2 omits order_id, action and applied from its action filter type.
  const applied = actions.filter((action) => action.order_id === order.id &&
    action.action === ChangeActionType.FULFILL_ITEM && "applied" in action && action.applied === true)
  return shipmentContents(order, fulfillment.items ?? [], applied)
}

/** shipment.created: tracking email. Honours Medusa's no_notification flag. */
export async function handleShipmentCreated(
  container: ResolverContainer,
  data: { id: string; no_notification?: boolean },
  config: EmailRuntimeConfig = loadEmailRuntimeConfig(),
  options: { idempotencySuffix?: string; expectedOrderId?: string } = {}
): Promise<ShipmentEmailOutcome> {
  // "failed" until the body proves otherwise: guarded() swallows errors, so a throw leaves it failed.
  let outcome: ShipmentEmailOutcome = "failed"
  await guarded(container, "shipment.created", async () => {
    if (data.no_notification) {
      outcome = "skipped"
      return
    }
    // A tracking number added after the shipment went out re-sends the shipped email under its own key.
    if (!options.idempotencySuffix && (await sendDeliveryShipment(container, data.id))) {
      outcome = "sent"
      return
    }
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as QueryLike
    const { data: rows } = await query.graph({
      entity: "fulfillment",
      fields: ["id", "labels.tracking_number", "labels.tracking_url", "order.id",
        "items.line_item_id", "items.quantity"],
      filters: { id: data.id },
    })
    const fulfillment = rows[0]
    const orderId: string | undefined = fulfillment?.order?.id
    if (!fulfillment || !orderId || (options.expectedOrderId && orderId !== options.expectedOrderId)) {
      loggerOf(container).info(`[email] shipment.created: fulfillment ${data.id} is not attached to an order`)
      outcome = "skipped"
      return
    }
    const order = await loadOrder(container, orderId, ["items.id", "items.detail.quantity"])
    if (!order || isLegacyOrder(order) || !order.email) {
      outcome = "skipped"
      return
    }
    const contents = await fulfilmentContents(container, order, fulfillment as { id: string; items?: ShipmentItem[] })
    if (!contents) {
      loggerOf(container).warn(`[email] shipment.created: fulfillment ${data.id} shipment contents could not be matched`)
      return
    }
    // A resend key names the exact label staff requested, never the first older label.
    const label = (fulfillment.labels ?? []).find(
      (l: { tracking_number?: string; tracking_url?: string } | null) => options.idempotencySuffix
        ? l?.tracking_number === options.idempotencySuffix
        : l?.tracking_number || l?.tracking_url
    )
    if (options.idempotencySuffix && !label) {
      outcome = "skipped"
      return
    }
    // Staff-entered link wins; otherwise the carrier page is built from the number (src/lib/tracking/carriers.ts).
    const tracking = resolveTracking({ trackingNumber: label?.tracking_number, trackingUrl: label?.tracking_url })
    const result = await sendEmail(
      container,
      {
        to: order.email,
        template: ORDER_SHIPPED_TEMPLATE,
        rendered: renderTemplate(
          {
            template: ORDER_SHIPPED_TEMPLATE,
            data: {
              order: buildOrderView(contents.order, config),
              partial: contents.partial,
              trackingNumber: tracking.number,
              trackingUrl: tracking.url,
              carrier: tracking.carrierLabel,
            },
          },
          brandOf(config)
        ),
        idempotencyKey: `${ORDER_SHIPPED_TEMPLATE}:${fulfillment.id}${options.idempotencySuffix ? `:tracking:${digest(options.idempotencySuffix, 10)}` : ""}`,
        ...(options.idempotencySuffix ? {
          trackingResend: { fulfillmentId: fulfillment.id, trackingNumber: options.idempotencySuffix },
        } : {}),
        trigger: "shipment.created",
        resource: { type: "order", id: order.id },
      },
      config
    )
    outcome = result.status
  })
  return outcome
}
