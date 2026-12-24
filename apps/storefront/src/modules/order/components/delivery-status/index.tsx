"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { getOrderDelivery, type OrderDeliveryData } from "@lib/data/delivery"
import { Heading } from "@modules/common/components/ui"
import { useEffect, useState } from "react"

export default function DeliveryStatus({
  orderId,
  initialData,
}: {
  orderId: string
  initialData?: OrderDeliveryData | null
}) {
  const [data, setData] = useState<OrderDeliveryData | null>(
    initialData ?? null,
  )
  const [error, setError] = useState(false)
  const requests = useRequestGeneration([orderId, initialData])
  useEffect(() => {
    let current = requests.begin()
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      current = requests.begin()
      return void getOrderDelivery(orderId)
        .then((d) => {
          if (!d) throw new Error("delivery unavailable")
          if (current()) {
            setData(d)
            setError(false)
            if (d.delivery) timer = setTimeout(refresh, 30_000)
          }
        })
        .catch(() => {
          if (current()) {
            setError(true)
            timer = setTimeout(refresh, 30_000)
          }
        })
    }
    if (initialData) {
      setData(initialData)
      if (initialData.delivery) timer = setTimeout(refresh, 30_000)
    } else refresh()
    return () => {
      requests.invalidate()
      if (timer) clearTimeout(timer)
    }
  }, [orderId, initialData, requests])
  if (error)
    return (
      <p role="status" className="text-danger">
        Delivery updates are temporarily unavailable. Please refresh to try
        again.
      </p>
    )
  if (!data?.delivery || !data.timeline) return null
  const timeline = data.timeline
  return (
    <section
      aria-labelledby="order-delivery-heading"
      className="original-delivery flex flex-col gap-3 border border-hairline rounded-panel bg-panel p-5"
    >
      <Heading level="h2" id="order-delivery-heading">
        Delivery window
      </Heading>
      <p>{data.delivery.label}</p>
      {data.delivery.eta && (
        <p>
          ETA:{" "}
          {new Intl.DateTimeFormat("en-US", {
            timeZone: "America/Los_Angeles",
            hour: "numeric",
            minute: "2-digit",
            timeZoneName: "short",
          }).format(new Date(data.delivery.eta))}
        </p>
      )}
      <ol aria-label="Order progress" className="original-order-progress">
        {[
          ["Placed", true],
          ["Paid", timeline.paid],
          ["Out for delivery", timeline.out],
          ["Delivered", timeline.delivered],
        ].map(([label, done]) => (
          <li key={String(label)} className={done ? "original-step-complete" : "original-step-pending"}>
            <span className={done ? "font-semibold" : "text-ui-fg-subtle"}>
              {label}: {done ? "Complete" : "Pending"}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}
