import { retrieveOrder, retrieveOrderTracking } from "@lib/data/orders"
import OrderCompletedTemplate from "@modules/order/templates/order-completed-template"
import { Metadata } from "next"
import { notFound } from "next/navigation"
import ClarityMask from "@modules/tracking/clarity-mask"

type Props = {
  params: Promise<{ id: string }>
}
export const metadata: Metadata = {
  title: "Order Confirmed",
  description: "View your order and payment details.",
  robots: { index: false, follow: false },
}

export default async function OrderConfirmedPage(props: Props) {
  const params = await props.params
  const order = await retrieveOrder(params.id)

  if (!order) {
    return notFound()
  }

  const tracking = await retrieveOrderTracking(order.id)

  return (
    <ClarityMask>
      <OrderCompletedTemplate order={order} tracking={tracking} />
    </ClarityMask>
  )
}
