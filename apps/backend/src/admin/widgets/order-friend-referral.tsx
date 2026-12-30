import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { Badge, Container, Heading, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { reasonInWords, stateInWords, type FriendOrderView } from "../lib/friend-rewards-words"

// Staff only. Shown on an order that is a friend's first order in the friend referral programme, and says why a reward was
// refused or taken back (limit reached, same phone or address ...). Renders nothing for any other order, and nothing when
// the read is refused or fails: it is an explanation, never a control.
async function read(orderId: string): Promise<FriendOrderView> {
  const response = await fetch(`/admin/loyalty/friends/orders/${encodeURIComponent(orderId)}`, { credentials: "include", headers: { Accept: "application/json" } })
  if (!response.ok) throw new Error(`Request failed (${response.status})`)
  return (await response.json()) as FriendOrderView
}

const OrderFriendReferralWidget = ({ data: order }: DetailWidgetProps<AdminOrder>) => {
  const { data } = useQuery({ queryKey: ["friend-order", order.id], queryFn: () => read(order.id), retry: false })
  const claim = data?.claim
  if (!claim) return null
  return (
    <Container className="divide-y p-0" data-testid="order-friend-referral">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h2">Friend referral</Heading>
        <Badge size="2xsmall" color={claim.state === "earned" ? "green" : claim.state === "refused" || claim.state === "reversed" ? "orange" : "grey"}>
          {claim.state}
        </Badge>
      </div>
      <div className="flex flex-col gap-1 px-6 py-3">
        <Text size="small">{stateInWords(claim.state, null)}</Text>
        {claim.reason && (
          <Text size="small" className="text-ui-fg-subtle" data-testid="friend-reason">
            Why: {reasonInWords(claim.reason)}
          </Text>
        )}
      </div>
    </Container>
  )
}

export const config = defineWidgetConfig({ zone: "order.details.after" })
export default OrderFriendReferralWidget
