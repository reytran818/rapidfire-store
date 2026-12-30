import { ContainerRegistrationKeys, MathBN } from "@medusajs/framework/utils"
import { toCents } from "../../modules/affiliate/lib/money"
import {
  type Brand,
  ORDER_DELIVERED_TEMPLATE,
  ORDER_REFUNDED_TEMPLATE,
  renderTemplate,
} from "../../modules/email/templates"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig } from "./config"
import { formatDate, formatMoney, toNumber } from "./money"
import { fulfilmentContents, IMPORT_ACTOR, loadOrder } from "./order-emails"
import { buildOrderView, isLegacyOrder, paymentKind, paymentMethodLabel } from "./order-view"
import { guarded, type ResolverContainer, sendEmail } from "./send"

// Order status emails added for EM5, kept apart from order-emails.ts (placed, cancelled, paid, shipped):
//   delivery.created  -> "order delivered" (only when staff mark a fulfilment delivered in the admin)
//   payment.refunded  -> "refund issued", one email per refund row (so two refunds are two emails, and a replay
//                        of the event never repeats one)
// Both skip imported orders and honour Medusa's no_notification flag where the event carries it.

type Logger = { info(m: string): void; warn(m: string): void; error(m: string): void }
type QueryLike = { graph: (args: Record<string, unknown>) => Promise<{ data: Array<Record<string, any>> }> }

function loggerOf(container: ResolverContainer): Logger {
  try {
    return container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  } catch {
    return console
  }
}

const brandOf = (config: EmailRuntimeConfig): Brand => ({
  storefrontUrl: config.storefrontUrl,
  complianceFooter: config.complianceFooter,
  supportEmail: config.supportEmail,
})

/** delivery.created ({ id: fulfillment id, no_notification }): tell the customer the order was marked delivered. */
export async function handleDeliveryCreated(
  container: ResolverContainer,
  data: { id: string; no_notification?: boolean },
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<void> {
  await guarded(container, "delivery.created", async () => {
    if (data.no_notification) {
      return
    }
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryLike
    const { data: rows } = await query.graph({
      entity: "fulfillment",
      fields: ["id", "delivered_at", "order.id", "items.line_item_id", "items.quantity"],
      filters: { id: data.id },
    })
    const fulfillment = rows[0]
    const orderId: string | undefined = fulfillment?.order?.id
    if (!fulfillment || !orderId) {
      loggerOf(container).info(`[email] delivery.created: fulfillment ${data.id} is not attached to an order`)
      return
    }
    const order = await loadOrder(container, orderId, ["items.id", "items.detail.quantity", "items.detail.delivered_quantity"])
    if (!order || isLegacyOrder(order) || !order.email) {
      return
    }
    // Only this package's items: the rest of the order may still be on its way. Unknown contents are not guessed.
    const contents = await fulfilmentContents(container, order, fulfillment as { id: string }).catch(() => null)
    // The order's own count decides whether something is still to come: the last of two packages completes it.
    const counts = (order.items ?? []).map((item) => (item as { detail?: Record<string, unknown> } | null)?.detail)
    const counted = counts.length > 0 && counts.every((detail) => detail?.delivered_quantity != null)
    // A package proven to hold the whole order wins: the count is too low when a pack size was raised after it was sent.
    const missing = counts.some((detail) => toNumber(detail?.delivered_quantity) < toNumber(detail?.quantity))
    const partial = contents?.partial !== false && (counted ? missing : contents?.partial ?? false)
    await sendEmail(
      container,
      {
        to: order.email,
        template: ORDER_DELIVERED_TEMPLATE,
        rendered: renderTemplate(
          {
            template: ORDER_DELIVERED_TEMPLATE,
            data: {
              order: buildOrderView(contents?.order ?? { ...order, items: [] }, config),
              partial,
              onePackage: contents?.partial,
              deliveredOn: formatDate(fulfillment.delivered_at),
            },
          },
          brandOf(config)
        ),
        idempotencyKey: `${ORDER_DELIVERED_TEMPLATE}:${fulfillment.id}`,
        trigger: "delivery.created",
        resource: { type: "order", id: order.id },
      },
      config
    )
  })
}

/** payment.refunded ({ id: payment id }): one "refund issued" email per refund that has not been told yet. */
export async function handlePaymentRefunded(
  container: ResolverContainer,
  paymentId: string,
  config: EmailRuntimeConfig = loadEmailRuntimeConfig()
): Promise<void> {
  await guarded(container, "payment.refunded", async () => {
    const logger = loggerOf(container)
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as QueryLike
    const { data } = await query.graph({
      entity: "payment",
      fields: [
        "id",
        "currency_code",
        "provider_id",
        "captures.id",
        "captures.amount",
        "captures.raw_amount",
        "refunds.id",
        "refunds.amount",
        "refunds.raw_amount",
        "refunds.created_by",
        "refunds.created_at",
        "payment_collection.order.id",
      ],
      filters: { id: paymentId },
    })
    const payment = data[0]
    const orderId: string | undefined = payment?.payment_collection?.order?.id
    if (!payment || !orderId) {
      logger.info(`[email] payment.refunded: payment ${paymentId} is not attached to an order`)
      return
    }
    const order = await loadOrder(container, orderId)
    if (!order || isLegacyOrder(order) || !order.email) {
      return
    }
    // Whole cents only: a refund under one cent (the sub-cent settle path, e.g. 0.002) is
    // bookkeeping, not money the customer sees, so it never gets an email.
    const cents = (value: unknown) => Math.round(toNumber(value) * 100)
    const refunds = ((payment.refunds ?? []) as Array<Record<string, any> | null>).filter(
      (r): r is Record<string, any> => Boolean(r) && r!.created_by !== IMPORT_ACTOR && cents(r!.amount) >= 1
    )
    // Full or partial is decided from the PAYMENT, never the order total: the refund workflow adds the refund credit
    // line before payment.refunded is released, so a full refund has already brought order.total to 0 here.
    // Full = after this refund (every refund row up to and including it, in creation order, sub-cent and imported
    // rows included because they are money too), the payment's exact refunds reach its exact captures, compared
    // in whole cents with the same rounding the refund ceiling uses (toCents).
    const capturedCents = toCents(MathBN.sum(...((payment.captures ?? []) as any[]).filter(Boolean).map(exactAmount)).toFixed())
    const ordered = ((payment.refunds ?? []) as Array<Record<string, any> | null>)
      .filter((r): r is Record<string, any> => Boolean(r))
      .sort((a, b) => timeOf(a.created_at) - timeOf(b.created_at) || String(a.id).localeCompare(String(b.id)))
    const refundedThrough = (refund: Record<string, any>): number => {
      const upTo = ordered.slice(0, ordered.findIndex((r) => r.id === refund.id) + 1)
      return toCents(MathBN.sum(...upTo.map(exactAmount)).toFixed())
    }
    const view = buildOrderView(order, config)
    const currency = payment.currency_code ?? order.currency_code
    const manual = ["crypto", "cashapp"].includes(paymentKind(payment.provider_id))
    for (const refund of refunds) {
      await sendEmail(
        container,
        {
          to: order.email,
          template: ORDER_REFUNDED_TEMPLATE,
          rendered: renderTemplate(
            {
              template: ORDER_REFUNDED_TEMPLATE,
              data: {
                order: view,
                amount: formatMoney(refund.amount, currency),
                methodLabel: paymentMethodLabel(payment.provider_id),
                manualPayout: manual,
                // The row itself is at least one cent (filtered above) and the payment held at least one cent.
                full: cents(refund.amount) >= 1 && capturedCents >= 1 && refundedThrough(refund) >= capturedCents,
              },
            },
            brandOf(config)
          ),
          idempotencyKey: `${ORDER_REFUNDED_TEMPLATE}:${refund.id}`,
          trigger: "payment.refunded",
          resource: { type: "order", id: order.id },
        },
        config
      )
    }
  })
}

// Exact decimal of a money row: the stored raw amount first, then Medusa's BigNumber shapes, then a plain number.
function exactAmount(row: Record<string, any>) {
  const raw = row?.raw_amount
  if (raw && typeof raw === "object" && raw.value !== undefined && raw.value !== null) return MathBN.convert(raw.value)
  const amount = row?.amount
  if (amount && typeof amount === "object") {
    if (amount.raw_?.value !== undefined) return MathBN.convert(amount.raw_.value)
    if (amount.value !== undefined) return MathBN.convert(amount.value)
    return MathBN.convert(toNumber(amount))
  }
  return MathBN.convert(amount ?? 0)
}

function timeOf(value: unknown): number {
  const t = value ? new Date(value as string).getTime() : NaN
  return Number.isFinite(t) ? t : 0
}
