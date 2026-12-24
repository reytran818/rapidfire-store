import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminOrder, DetailWidgetProps } from "@medusajs/framework/types"
import { Alert, Badge, Button, Container, Heading, Input, Select, Text, toast } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { staffRequest, useStaffMe, when } from "../lib/staff-api"

type TrackingResponse = {
  carriers: Array<{ key: string; label: string }>
  fulfillments: Array<{
    id: string
    shipped_at: string | null
    canceled_at: string | null
    open: boolean
    item_count: number
    tracking: Array<{ number: string | null; url: string | null; carrier: string | null }>
  }>
  has_open_fulfillment: boolean
}

// Open fulfillments ship through Medusa. Shipped fulfillments accept tracking with an explicit, default-off email resend.
const OrderTrackingWidget = ({ data: order }: DetailWidgetProps<AdminOrder>) => {
  const queryClient = useQueryClient()
  const me = useStaffMe()
  const [carrier, setCarrier] = useState("auto")
  const [number, setNumber] = useState("")
  const [notify, setNotify] = useState(true)
  const [resend, setResend] = useState(false)
  const [fulfillmentId, setFulfillmentId] = useState<string | null>(null)
  const key = ["order-tracking", order.id]
  const { data, isLoading, isError, error } = useQuery({ queryKey: key, queryFn: () => staffRequest<TrackingResponse>(`/orders/${order.id}/tracking`) })
  const ship = useMutation({
    mutationFn: (id: string) =>
      staffRequest<{ result: { message: string } }>(`/orders/${order.id}/tracking`, {
        method: "POST",
        body: JSON.stringify({ fulfillment_id: id, carrier: carrier === "auto" ? null : carrier, tracking_number: number, notify_customer: notify, resend_email: resend }),
      }),
    onSuccess: (r) => {
      toast.success(r.result.message)
      setNumber("")
      setResend(false)
      void queryClient.invalidateQueries({ queryKey: key })
      void queryClient.invalidateQueries()
    },
    onError: (e) => toast.error((e as Error).message),
  })

  if (isError) {
    return (
      <Container className="p-6">
        <Alert variant="error">{(error as Error).message}</Alert>
      </Container>
    )
  }
  if (isLoading || !data || data.fulfillments.length === 0) {
    return null
  }
  const eligible = data.fulfillments.filter((f) => !f.canceled_at && (f.open || f.shipped_at))
  const selected = eligible.find((f) => f.id === fulfillmentId) ?? eligible[0]
  const target = selected?.id ?? null
  const alreadyShipped = !!selected?.shipped_at
  const canShip = me.can("orders.fulfil")

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Tracking</Heading>
      </div>
      <div className="flex flex-col gap-y-2 px-6 py-3">
        {data.fulfillments.map((f, i) => (
          <div key={f.id} className="flex flex-col gap-y-1">
            <div className="flex items-center gap-x-2">
              <Text size="small" weight="plus">
                Shipment {i + 1} ({f.item_count} item{f.item_count === 1 ? "" : "s"})
              </Text>
              <Badge size="2xsmall" color={f.canceled_at ? "red" : f.shipped_at ? "green" : "orange"}>
                {f.canceled_at ? "Canceled" : f.shipped_at ? `Shipped ${when(f.shipped_at)}` : "Not shipped yet"}
              </Badge>
            </div>
            {f.tracking.map((t, j) => (
              <Text key={j} size="small" className="text-ui-fg-subtle">
                {t.carrier ? `${t.carrier}: ` : ""}
                {t.url ? (
                  <a href={t.url} target="_blank" rel="noopener noreferrer" className="text-ui-fg-interactive">
                    {t.number ?? "Track"}
                  </a>
                ) : (
                  (t.number ?? "-")
                )}
              </Text>
            ))}
          </div>
        ))}
      </div>
      {eligible.length > 0 && (
        <div className="flex flex-col gap-y-3 px-6 py-4">
          <Text size="small" weight="plus">{alreadyShipped ? "Add tracking" : "Ship with tracking"}</Text>
          {eligible.length > 1 && (
            <Select size="small" value={target ?? undefined} onValueChange={(id) => {
              setFulfillmentId(id)
              setResend(false)
            }}>
              <Select.Trigger aria-label="Which shipment">
                <Select.Value />
              </Select.Trigger>
              <Select.Content>
                {eligible.map((f) => (
                  <Select.Item key={f.id} value={f.id}>
                    Shipment {data.fulfillments.findIndex((item) => item.id === f.id) + 1} ({f.item_count} items, {f.shipped_at ? "shipped" : "not shipped"})
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
          )}
          <div className="flex gap-x-2">
            <Select size="small" value={carrier} onValueChange={setCarrier}>
              <Select.Trigger className="w-32" aria-label="Carrier">
                <Select.Value />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="auto">Detect</Select.Item>
                {data.carriers.map((c) => (
                  <Select.Item key={c.key} value={c.key}>
                    {c.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
            <Input size="small" aria-label="Tracking number" placeholder="Tracking number" value={number} onChange={(e) => setNumber(e.target.value)} />
          </div>
          <label className="flex items-center gap-x-2">
            <input type="checkbox" checked={alreadyShipped ? resend : notify} onChange={(e) => alreadyShipped ? setResend(e.target.checked) : setNotify(e.target.checked)} />
            <Text size="small">{alreadyShipped ? "Resend shipped email with this tracking number" : "Email the customer"}</Text>
          </label>
          <Button size="small" disabled={!canShip || !number.trim() || !target || ship.isPending} isLoading={ship.isPending} onClick={() => target && ship.mutate(target)}>
            {alreadyShipped ? "Add tracking" : "Mark shipped with tracking"}
          </Button>
          {!canShip && (
            <Text size="xsmall" className="text-ui-fg-subtle">
              Your role cannot ship orders.
            </Text>
          )}
        </div>
      )}
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "order.details.side.after",
})

export default OrderTrackingWidget
