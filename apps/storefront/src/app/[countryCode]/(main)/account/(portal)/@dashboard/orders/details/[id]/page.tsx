import { retrieveCustomer } from "@lib/data/customer"
import { getOrderDelivery } from "@lib/data/delivery"
import { retrieveOrder, retrieveOrderTracking } from "@lib/data/orders"
import { getContact } from "@lib/data/shop-info"
import OrderDetailsTemplate from "@modules/order/templates/order-details-template"
import { Metadata } from "next"
import { notFound } from "next/navigation"

type Props = {
  params: Promise<{ id: string }>
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  if (!await retrieveCustomer()) return { title: "Sign in", robots: { index: false, follow: false } }
  const params = await props.params
  const order = await retrieveOrder(params.id)

  if (!order) {
    notFound()
  }

  return {
    title: `Order #${order.display_id}`,
    description: `View your order`,
    robots: { index: false, follow: false },
  }
}

export default async function OrderDetailPage(props: Props) {
  if (!await retrieveCustomer()) return null
  const params = await props.params
  const order = await retrieveOrder(params.id)

  if (!order) {
    notFound()
  }

  const [tracking, delivery] = await Promise.all([retrieveOrderTracking(order.id), getOrderDelivery(order.id).catch(() => null)])

  return <OrderDetailsTemplate order={order} tracking={tracking} delivery={delivery} hasContact={(await getContact()).channels.length > 0} />
}
