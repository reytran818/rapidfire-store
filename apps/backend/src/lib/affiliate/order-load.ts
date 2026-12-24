import { BigNumber, ContainerRegistrationKeys, getLineItemTotals, MathBN } from "@medusajs/framework/utils"
import { toCents } from "../../modules/affiliate/lib/money"
import type { Scope } from "./service"

export const AFFILIATE_ORDER_FIELDS = [
  "id",
  "display_id",
  "custom_display_id",
  "status",
  "created_at",
  "email",
  "currency_code",
  "metadata",
  "customer_id",
  "item_subtotal",
  "items.discount_subtotal",
  "items.is_tax_inclusive",
  "items.tax_lines.rate",
  "items.adjustments.amount",
  "items.adjustments.is_tax_inclusive",
  "shipping_total",
  "tax_total",
  "total",
  "cart.id",
  "items.unit_price",
  "items.quantity",
  "items.detail.quantity",
  "items.detail.return_received_quantity",
  "payment_collections.status",
  "payment_collections.captured_amount",
  "payment_collections.refunded_amount",
  "payment_collections.payments.captured_at",
  "payment_collections.payments.canceled_at",
  "payment_collections.payments.captures.created_at",
]

type Num = unknown

export type RawAffiliateOrder = {
  id: string
  display_id?: number | null
  custom_display_id?: string | number | null
  status?: string | null
  created_at: Date | string
  email?: string | null
  currency_code: string
  metadata?: Record<string, unknown> | null
  customer_id?: string | null
  item_subtotal?: Num
  discount_subtotal?: Num
  shipping_total?: Num
  tax_total?: Num
  total?: Num
  cart?: { id?: string | null } | null
  items?: Array<{
    discount_subtotal?: Num
    is_tax_inclusive?: boolean
    tax_lines?: Array<{ rate: number }>
    adjustments?: Array<{ amount: number; is_tax_inclusive?: boolean }>
    unit_price?: Num
    quantity?: Num
    detail?: { quantity?: Num; return_received_quantity?: Num } | null
  } | null> | null
  payment_collections?: Array<{
    status?: string | null
    captured_amount?: Num
    refunded_amount?: Num
    payments?: Array<{
      captured_at?: Date | string | null
      canceled_at?: Date | string | null
      captures?: Array<{ created_at?: Date | string | null } | null> | null
    } | null> | null
  } | null> | null
}

export async function loadAffiliateOrder(scope: Scope, orderId: string): Promise<RawAffiliateOrder | null> {
  const query = scope.resolve(ContainerRegistrationKeys.QUERY) as {
    graph: (a: { entity: string; fields: string[]; filters?: Record<string, unknown> }) => Promise<{ data: unknown[] }>
  }
  const { data } = await query.graph({ entity: "order", fields: AFFILIATE_ORDER_FIELDS, filters: { id: orderId } })
  return (data[0] as RawAffiliateOrder | undefined) ?? null
}

/** Medusa exposes the tax-exclusive discount on each item, not as an order-wide item aggregate. */
export function itemDiscountSubtotalCents(order: Pick<RawAffiliateOrder, "items">): number {
  const amounts = (order.items ?? []).map((item) => {
    const value = item?.discount_subtotal
    const raw = value && typeof value === "object" && "value" in value ? value.value : value
    const amount = Number(raw ?? 0)
    return Number.isFinite(amount) ? amount : 0
  })
  return toCents(MathBN.sum(...amounts).toNumber())
}

/** The order's money as the commission maths needs it, in cents. */
export function orderMoney(order: RawAffiliateOrder) {
  const collections = (order.payment_collections ?? []).filter(Boolean) as NonNullable<RawAffiliateOrder["payment_collections"]>
  let captured = 0
  let refunded = 0
  let last: Date | null = null
  for (const pc of collections) {
    captured += toCents(pc?.captured_amount)
    refunded += toCents(pc?.refunded_amount)
    for (const payment of pc?.payments ?? []) {
      for (const cap of payment?.captures ?? []) {
        if (cap?.created_at) {
          const at = new Date(cap.created_at)
          if (!last || at > last) {
            last = at
          }
        }
      }
    }
  }
  // Creation and received value share the original basis, never the shrinking current order totals.
  const originalItems = !!order.items?.length && order.items.every((item) => item && typeof item.is_tax_inclusive === "boolean")
  let subtotal = MathBN.convert(0)
  let discount = MathBN.convert(0)
  let returned = MathBN.convert(0)
  for (const item of order.items ?? []) {
    const quantity = Number(item?.detail?.quantity ?? item?.quantity ?? 0)
    const received = Math.min(quantity, Number(item?.detail?.return_received_quantity ?? 0))
    if (!item || quantity <= 0) continue
    const totals = getLineItemTotals({
      id: "affiliate-line", unit_price: new BigNumber(Number(item.unit_price ?? 0)), quantity: new BigNumber(quantity),
      is_tax_inclusive: item.is_tax_inclusive ?? false, tax_lines: item.tax_lines ?? [], adjustments: item.adjustments ?? [],
    }, {})
    subtotal = MathBN.add(subtotal, totals.subtotal)
    discount = MathBN.add(discount, totals.discount_subtotal)
    returned = MathBN.add(returned, MathBN.div(MathBN.mult(MathBN.sub(totals.subtotal, totals.discount_subtotal), received), quantity))
  }
  const returnedItemCents = MathBN.mult(returned, 100).integerValue(4).toNumber()
  return {
    nonItemCents: toCents(order.shipping_total) + toCents(order.tax_total),
    returnedItemCents,
    itemSubtotalCents: originalItems ? MathBN.mult(subtotal, 100).integerValue(4).toNumber() : toCents(order.item_subtotal),
    discountSubtotalCents: originalItems ? MathBN.mult(discount, 100).integerValue(4).toNumber() : itemDiscountSubtotalCents(order),
    totalCents: toCents(order.total),
    capturedCents: captured,
    refundedCents: refunded,
    lastCapturedAt: last,
  }
}
