import { defineRouteConfig } from "@medusajs/admin-sdk"
import {
  Alert,
  Badge,
  Button,
  Container,
  Heading,
  Input,
  Label,
  Text,
} from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { deliveryRequest, type DeliveryView } from "../../lib/delivery-api"
import { DeliveryOrderActions } from "../../widgets/order-delivery"

type Order = {
  order_id: string
  display_id: number
  delivery: DeliveryView
  area: string
  zip: string
  payment_status: string
  cashapp_unpaid: boolean
  attention_reason: string | null
  out: boolean
  delivered: boolean
  status: string
}
const DeliveriesPage = () => {
  const [day, setDay] = useState(() =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date()),
  )
  const [offset, setOffset] = useState(0)
  const [activeOrder, setActiveOrder] = useState<string | null>(null)
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ["deliveries", day, offset],
    queryFn: () =>
      deliveryRequest<{ orders: Order[]; next_offset: number | null }>(
        `deliveries?day=${day}&offset=${offset}`,
      ),
  })
  return (
    <Container className="flex flex-col gap-5">
      <Heading>Deliveries</Heading>
      <Text>
        Orders grouped by delivery window. Dates and windows use
        America/Los_Angeles.
      </Text>
      <Label htmlFor="dispatch-day">Delivery day</Label>
      <Input
        id="dispatch-day"
        type="date"
        value={day}
        onChange={(e) => {
          setDay(e.target.value)
          setOffset(0)
        }}
      />
      <Button variant="secondary" onClick={() => void refetch()}>
        Refresh
      </Button>
      {isLoading && <Text>Loading deliveries...</Text>}
      {error && <Alert variant="error">{error.message}</Alert>}
      {data && !data.orders.length && (
        <Text>No deliveries scheduled for this day.</Text>
      )}
      {data?.orders.map((o, i, rows) => (
        <section
          key={o.order_id}
          className="border rounded p-4 flex flex-col gap-3"
        >
          {(i === 0 || rows[i - 1].delivery.start !== o.delivery.start) && (
            <Heading level="h2">{o.delivery.label}</Heading>
          )}
          <Link to={`/orders/${o.order_id}`} className="underline">
            Order #{o.display_id}
          </Link>
          <Text>
            {o.area} {o.zip} | {o.payment_status} | {o.status} |{" "}
            {o.delivered ? "Delivered" : o.out ? "Out for delivery" : "Placed"}
          </Text>
          {o.cashapp_unpaid && (
            <Badge color="orange">Cash App unpaid: do not dispatch</Badge>
          )}
          <Button
            variant="secondary"
            aria-expanded={activeOrder === o.order_id}
            onClick={() =>
              setActiveOrder(activeOrder === o.order_id ? null : o.order_id)
            }
          >
            Manage delivery
          </Button>
          {activeOrder === o.order_id && (
            <DeliveryOrderActions orderId={o.order_id} />
          )}
        </section>
      ))}
      <div className="flex gap-2">
        <Button
          variant="secondary"
          disabled={!offset}
          onClick={() => setOffset(Math.max(0, offset - 100))}
        >
          Previous
        </Button>
        <Button
          variant="secondary"
          disabled={data?.next_offset == null}
          onClick={() => setOffset(data?.next_offset ?? 0)}
        >
          Next
        </Button>
      </div>
    </Container>
  )
}
export const config = defineRouteConfig({
  label: "Deliveries",
  nested: "/orders",
  rank: 5,
})
export default DeliveriesPage
