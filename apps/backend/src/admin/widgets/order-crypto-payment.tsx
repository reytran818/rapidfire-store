import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { Badge, Container, Heading, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"

type OrderCrypto = {
  payment_id: string
  payment_status: "canceled" | "captured" | "authorized"
  needs_staff_action: boolean
  message: string | null
  chain: string | null
  tx_hash: string | null
  amount: string | null
}

const STATUS = {
  authorized: { label: "Received on-chain, not captured", color: "blue" },
  captured: { label: "Captured", color: "green" },
  canceled: { label: "Payment canceled in Medusa", color: "red" },
} as const

async function getOrderCrypto(orderId: string): Promise<{ crypto: OrderCrypto | null }> {
  const response = await fetch(`/admin/crypto/orders/${orderId}`, {
    credentials: "include",
    headers: { Accept: "application/json" },
  })
  if (!response.ok) {
    throw new Error(`Request failed (${response.status})`)
  }
  return response.json()
}

// Shown on every order page; renders nothing unless the order was paid with crypto.
// Staff-only data (transaction hash, reason) from GET /admin/crypto/orders/:id.
const OrderCryptoWidget = ({ data: order }: DetailWidgetProps<AdminOrder>) => {
  const { data } = useQuery({
    queryKey: ["crypto-order", order.id],
    queryFn: () => getOrderCrypto(order.id),
  })
  const crypto = data?.crypto
  if (!crypto) {
    return null
  }
  const status = STATUS[crypto.payment_status]
  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h2">Crypto payment</Heading>
        <Badge color={status.color}>{status.label}</Badge>
      </div>
      {crypto.needs_staff_action && crypto.message && (
        <div className="bg-ui-bg-subtle px-6 py-3">
          <Text size="small" weight="plus" className="text-ui-fg-error">
            {crypto.message}
          </Text>
        </div>
      )}
      <div className="px-6 py-3">
        <Text size="small" className="text-ui-fg-subtle">
          {crypto.chain ?? "Unknown network"} transaction{" "}
          <span className="font-mono break-all">{crypto.tx_hash ?? "-"}</span>
          {crypto.amount ? `, amount ${crypto.amount} (smallest unit)` : ""}. Payment {crypto.payment_id}.
        </Text>
      </div>
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "order.details.before",
})

export default OrderCryptoWidget
