import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { deliveryService, type DeliveryScope } from "./guard"
import { publicHold } from "./availability"

export async function orderDelivery(
  scope: DeliveryScope,
  orderId: string,
  attach = false,
) {
  const service = deliveryService(scope)
  const [booked] = await service.listDeliveryHolds(
    { order_id: orderId },
    { take: 1 },
  )
  if (booked) return service.hold(booked.cart_id)
  const { data } = await scope.resolve(ContainerRegistrationKeys.QUERY).graph({
    entity: "order_cart",
    fields: ["cart_id"],
    filters: { order_id: orderId },
  })
  if (!data[0]?.cart_id) return null
  return attach
    ? service.mutate({
        action: "commit",
        cart_id: data[0].cart_id,
        order_id: orderId,
      })
    : service.hold(data[0].cart_id)
}
export async function orderDeliveryView(scope: DeliveryScope, orderId: string) {
  return publicHold(await orderDelivery(scope, orderId), true)
}

export const PRE_FEATURE_DELIVERY_ATTENTION =
  "Payment started before delivery windows were enabled; contact the shopper to arrange delivery"

export async function orderDeliveryAttention(
  scope: DeliveryScope,
  orderId: string,
) {
  const { data } = await scope.resolve(ContainerRegistrationKeys.QUERY).graph({
    entity: "order_cart",
    fields: ["cart_id"],
    filters: { order_id: orderId },
  })
  const cartId = data[0]?.cart_id
  if (!cartId) return null
  const binding = await deliveryService(scope).paymentBinding(cartId)
  return binding?.needs_attention ? PRE_FEATURE_DELIVERY_ATTENTION : null
}
