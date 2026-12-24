import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import {
  Alert,
  Button,
  Container,
  Heading,
  Input,
  Label,
  Text,
  toast,
} from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { useStaffMe } from "../lib/staff-api"
import { deliveryRequest, type DeliveryView } from "../lib/delivery-api"

export function DeliveryOrderActions({ orderId }: { orderId: string }) {
  const cache = useQueryClient()
  const me = useStaffMe()
  const canFulfil = me.data?.permissions.includes("orders.fulfil") ?? false
  const canRead = !!me.data?.permissions.some(p => p === "customers.view" || p === "deliveries.view")
  const [eta, setEta] = useState("")
  const [start, setStart] = useState("")
  const path = `deliveries/orders/${orderId}`
  const { data, error, isLoading } = useQuery({
    queryKey: ["order-delivery", orderId],
    enabled: canRead,
    queryFn: () =>
      deliveryRequest<{
        delivery: DeliveryView | null
        fulfillment_status: string | null
        needs_attention: boolean
        active: boolean
        windows: DeliveryView[]
        attention_reason: string | null
      }>(path),
  })
  const action = useMutation({
    mutationFn: (action: string) =>
      deliveryRequest(path, {
        action,
        ...(action === "out"
          ? { eta: eta ? new Date(eta).toISOString() : null }
          : {}),
        ...(action === "move" ? { start } : {}),
      }),
    onSuccess: () => {
      toast.success("Delivery updated")
      void cache.invalidateQueries()
    },
    onError: (e: Error) => toast.error(e.message),
  })
  if (!canRead) return null
  if (error) return <Alert variant="error">{error.message}</Alert>
  if (isLoading) return <Text>Loading delivery...</Text>
  if (!data?.delivery)
    return data?.attention_reason ? (
      <Alert variant="warning">
        Needs staff attention: {data.attention_reason}
      </Alert>
    ) : null
  if (!data.active)
    return <Text>{data.delivery.label} (delivery canceled)</Text>
  return (
    <div className="flex flex-col gap-3">
      <Text>{data.delivery.label}</Text>
      <Text>Dispatch: {data.fulfillment_status?.replace(/_/g, " ") ?? "Unknown"}</Text>
      <Text>Recorded ETA: {data.delivery.eta ?? "Not recorded"}</Text>
      {data.attention_reason && (
        <Alert variant="warning">
          Needs staff attention: {data.attention_reason}
        </Alert>
      )}
      {canFulfil && <>
      <Label htmlFor={`eta-${orderId}`}>ETA (optional, your local time)</Label>
      <Input
        id={`eta-${orderId}`}
        type="datetime-local"
        value={eta}
        onChange={(e) => setEta(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={action.isPending}
          onClick={() => action.mutate("out")}
        >
          Out for delivery
        </Button>
        <Button
          variant="secondary"
          disabled={action.isPending}
          onClick={() => action.mutate("delivered")}
        >
          Delivered
        </Button>
      </div>
      <Label htmlFor={`window-${orderId}`}>Move to another window</Label>
      <select
        id={`window-${orderId}`}
        className="bg-ui-bg-base border rounded p-2"
        value={start}
        onChange={(e) => setStart(e.target.value)}
      >
        <option value="">Choose a window</option>
        {data.windows.map((w) => (
          <option key={w.start} value={w.start}>
            {w.label}
          </option>
        ))}
      </select>
      <Button
        variant="secondary"
        disabled={!start || action.isPending}
        onClick={() => action.mutate("move")}
      >
        Change window and email customer
      </Button>
      </>}
    </div>
  )
}
const OrderDeliveryWidget = ({ data }: DetailWidgetProps<AdminOrder>) => (
  <Container>
    <Heading level="h2">Delivery window</Heading>
    <DeliveryOrderActions orderId={data.id} />
  </Container>
)
export const config = defineWidgetConfig({ zone: "order.details.side.after" })
export default OrderDeliveryWidget
