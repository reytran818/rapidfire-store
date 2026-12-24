import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { Badge, Container, Heading, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import {
  formatDate,
  getOrderReferral,
  money,
  reasonLabel,
  REFERRAL_STATUS_LABEL,
  STATUS_COLOR,
} from "../routes/affiliates/affiliate-api"

// Shown on every order page; renders nothing unless the order came through a referral code.
const OrderAffiliateWidget = ({ data: order }: DetailWidgetProps<AdminOrder>) => {
  const { data } = useQuery({
    queryKey: ["affiliate-order", order.id],
    queryFn: () => getOrderReferral(order.id),
  })
  const r = data?.referral
  if (!r) {
    return null
  }
  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h2">Affiliate referral</Heading>
        <Badge size="2xsmall" color={STATUS_COLOR[r.status] ?? "grey"}>
          {REFERRAL_STATUS_LABEL[r.status] ?? r.status}
        </Badge>
      </div>
      {[
        [
          "Affiliate",
          data?.affiliate ? (
            <Link key="a" to={`/affiliates/${data.affiliate.id}`} className="text-ui-fg-interactive">
              {data.affiliate.name}
            </Link>
          ) : (
            "-"
          ),
        ],
        ["Code", <span key="c" className="font-mono">{data?.code ?? r.code}</span>],
        ["Commission basis", `${money(r.basis_amount, r.currency_code)} at ${r.rate_percent}% (after discounts, no shipping or tax)`],
        [
          "Commission",
          r.commission_amount === r.accrued_amount
            ? money(r.commission_amount, r.currency_code)
            : `${money(r.commission_amount, r.currency_code)} (earned ${money(r.accrued_amount, r.currency_code)}, reduced by refund or cancellation)`,
        ],
        ...(r.status === "pending" && r.eligible_at ? [["Payable from", formatDate(r.eligible_at)]] : []),
        ...(r.status === "pending" && !r.eligible_at ? [["Waiting for", "payment in full"]] : []),
        ...(r.reason ? [["Note", reasonLabel(r.reason)]] : []),
      ].map(([label, value]) => (
        <div key={String(label)} className="grid grid-cols-2 items-start gap-4 px-6 py-2">
          <Text size="small" weight="plus" leading="compact" className="text-ui-fg-subtle">
            {label}
          </Text>
          <div className="text-ui-fg-base text-sm leading-5 break-words">{value}</div>
        </div>
      ))}
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "order.details.side.after",
})

export default OrderAffiliateWidget
