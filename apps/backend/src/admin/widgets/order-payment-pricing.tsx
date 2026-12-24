import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { Container, Heading, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"

type CreditLine = { reference?: string | null; reference_id?: string | null; amount?: number | string | null; metadata?: Record<string, unknown> | null }
type Item = { id: string; title?: string; metadata?: Record<string, unknown> | null; quantity?: number; unit_price?: number | string }

const money = (value: number) => `$${Math.abs(value).toFixed(2)}`

// Deals & fees: shows the crypto discount / Cash App fee that is part of this order's total, and the deal bundles in it.
// Renders nothing for an order without either.
const OrderPaymentPricingWidget = ({ data: order }: DetailWidgetProps<AdminOrder>) => {
  const { data } = useQuery({
    queryKey: ["order-payment-pricing", order.id],
    queryFn: async () => {
      const response = await fetch(`/admin/orders/${order.id}?fields=${encodeURIComponent("*credit_lines,*items")}`, { credentials: "include" })
      const body = (await response.json()) as { order?: { credit_lines?: CreditLine[]; items?: Item[] } }
      return body.order ?? {}
    },
  })
  const lines = (data?.credit_lines ?? []).filter((l) => l.reference === "payment_method_discount" || l.reference === "payment_method_fee")
  const bundles = new Map<string, { title: string; units: number; total: number }>()
  for (const item of data?.items ?? []) {
    const b = item.metadata?.bundle as { instance_id?: string; deal_title?: string } | undefined
    if (b?.instance_id) {
      const entry = bundles.get(b.instance_id) ?? { title: b.deal_title ?? "Deal bundle", units: 0, total: 0 }
      entry.units += Number(item.quantity ?? 0)
      entry.total += Number(item.quantity ?? 0) * Number(item.unit_price ?? 0)
      bundles.set(b.instance_id, entry)
    }
  }
  if (!lines.length && !bundles.size) {
    return null
  }
  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Payment method pricing and deals</Heading>
      </div>
      {lines.map((line, i) => {
        const amount = Number(line.amount ?? 0)
        const discount = line.reference === "payment_method_discount"
        const percent = line.metadata?.percent
        return (
          <div key={i} className="flex items-center justify-between px-6 py-3">
            <Text size="small" weight="plus">
              {discount ? "Crypto discount" : "Cash App fee"}
              {percent ? ` (${String(percent)}%)` : ""}
            </Text>
            <Text size="small">{`${discount ? "-" : "+"}${money(amount)}`}</Text>
          </div>
        )
      })}
      {Array.from(bundles.values()).map((b, i) => (
        <div key={i} className="flex items-center justify-between px-6 py-3">
          <Text size="small" weight="plus">
            {b.title} ({b.units} items, bundle price)
          </Text>
          <Text size="small">{money(b.total)}</Text>
        </div>
      ))}
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "order.details.side.after",
})

export default OrderPaymentPricingWidget
