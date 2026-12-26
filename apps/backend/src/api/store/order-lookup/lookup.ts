import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { deliveryOrderPaid } from "../../../lib/delivery/paid"
import { DELIVERY_TIMELINE_FIELDS, deliveryTimeline } from "../../../lib/delivery/timeline"
import { normaliseEmail } from "../../../lib/email/marketing-rules"
import { toNumber } from "../../../lib/email/money"
import { displayIdOf, isLegacyOrder } from "../../../lib/email/order-view"
import { loadPaidCheckTotal } from "../../../modules/cashapp-payment/lib/fulfillment-guard"
import { paymentRefundCeilingCents } from "../../../modules/loyalty/lib/refund-ceiling"
import { publicTracking } from "../orders/[id]/tracking/route"

/**
 * Where an order stands, in the words a shopper needs. `past`: from the previous shop, which left no shipments behind. `refunded`: all of
 * the money went back, and not all of the goods went out.
 */
export type OrderStage = "canceled" | "past" | "unpaid" | "preparing" | "refunded" | "partly_shipped" | "shipped" | "delivered"

/** The number as our emails print it: "# 1042", "01042" and "00mq-lcyb-0a" are the same ones typed by hand. */
export function normaliseOrderNumber(value: string): string | null {
  const number = value.trim().replace(/^#\s*/, "").toUpperCase().replace(/^0+(?=\d+$)/, "")
  return /^[A-Z0-9][A-Z0-9-]{0,31}$/.test(number) ? number : null
}

const STAGE_FIELDS = [
  "id", "display_id", "custom_display_id", "metadata", "items.detail.shipped_quantity", "fulfillments.metadata",
  ...DELIVERY_TIMELINE_FIELDS,
  "payment_collections.id",
  ...["id", "provider_id", "amount", "raw_amount", "captured_at", "canceled_at", "captures.amount", "captures.raw_amount", "refunds.amount", "refunds.raw_amount"]
    .map((field) => `payment_collections.payments.${field}`),
]

type LookupOrder = {
  id: string
  email?: string | null
  status?: string | null
  created_at?: unknown
  display_id?: number | null
  custom_display_id?: string | null
  metadata?: Record<string, unknown> | null
  items?: Array<{ detail?: { quantity?: unknown; shipped_quantity?: unknown; delivered_quantity?: unknown } | null } | null> | null
  fulfillments?: Array<NonNullable<Parameters<typeof publicTracking>[0]>[number] & { shipped_at?: unknown; delivered_at?: unknown }> | null
  payment_collections?: NonNullable<Parameters<typeof deliveryOrderPaid>[0]>["payment_collections"]
}

/** Nothing is left of what was taken, by the same sum as in the Refund form. A free order was never charged. */
const allRefunded = ({ payment_collections }: Pick<LookupOrder, "payment_collections">): boolean => {
  const charged = (payment_collections ?? []).flatMap((collection) => (collection?.payments ?? []) as Array<Parameters<typeof paymentRefundCeilingCents>[0]>)
    .filter(({ captures }) => captures?.length)
  return charged.length > 0 && charged.every((payment) => paymentRefundCeilingCents(payment) === 0)
}

/** `paid` is the fulfillment guard's answer, as everywhere else: it stays so after a refund. Pure. */
export function orderStage(order: Omit<LookupOrder, "id">, paid: boolean): OrderStage {
  if (order.status === "canceled") return "canceled"
  if (isLegacyOrder(order)) return "past"
  const { out, delivered } = deliveryTimeline(order, paid)
  if (delivered) return "delivered"
  const whole = (order.items ?? []).every((item) => toNumber(item?.detail?.shipped_quantity) >= toNumber(item?.detail?.quantity))
  if (out && whole) return "shipped"
  if (paid && allRefunded(order)) return "refunded"
  if (out) return "partly_shipped"
  return paid ? "preparing" : "unpaid"
}

type Graph = { graph(args: { entity: string; fields: string[]; filters: Record<string, unknown> }): Promise<{ data: LookupOrder[] }> }

/**
 * The order with this number AND this email, or null: a caller learns nothing about which of the two was wrong. What comes back
 * says where the order is and no more: never its id (which opens the whole order), nor names, addresses, items or money.
 */
export async function lookUpOrder(scope: MedusaContainer, number: string, email: string) {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as Graph
  const { data } = await query.graph({
    entity: "order",
    fields: ["id", "email", "display_id", "custom_display_id"],
    filters: {
      is_draft_order: false,
      // A longer number does not fit the column of our own numbers, and the database refuses the question.
      ...(/^\d{1,9}$/.test(number) ? { $or: [{ custom_display_id: number }, { display_id: Number(number) }] } : { custom_display_id: number }),
    },
  })
  const match = data.find((order) => normaliseEmail(order.email) === email)
  if (!match) return null
  const { data: [order] } = await query.graph({ entity: "order", fields: STAGE_FIELDS, filters: { id: match.id } })
  if (!order) return null
  return {
    number: displayIdOf(order),
    placed_at: order.created_at,
    stage: orderStage(order, deliveryOrderPaid(order, await loadPaidCheckTotal(scope, order.id))),
    tracking: publicTracking(order.fulfillments),
  }
}
