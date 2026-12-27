import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { deletePaymentSessionsWorkflow } from "@medusajs/core-flows"
import type { DeliveryMutation } from "../../modules/delivery/service"
import {
  deliveryAttemptsRetirable,
  deliveryCart,
  deliveryMoneyMoved,
  deliveryService,
} from "./guard"
import { normalizeZip } from "./windows"

export const deliveryAttemptLockKey = (cartId: string) =>
  `delivery:attempt:${cartId}`

export async function reselectDeliveryWindow(
  container: MedusaContainer,
  input: DeliveryMutation,
) {
  return container.resolve(Modules.LOCKING).execute(
    deliveryAttemptLockKey(input.cart_id),
    async () => {
      const cart = await deliveryCart(container, input.cart_id)
      if (cart.completed_at)
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "This cart already has an order",
          "shopper_refusal",
        )
      const sessions = cart.payment_collection?.payment_sessions ?? []
      const service = deliveryService(container)
      const binding = await service.paymentBinding(
        input.cart_id,
        cart.payment_collection?.id,
      )
      // Renew only the identical immutable promise. The reservation transaction
      // rechecks schedule, ZIP and capacity before extending the hold.
      if (
        input.action === "reserve" &&
        binding?.enabled &&
        binding.start === input.start &&
        binding.zip === normalizeZip(cart.shipping_address?.postal_code) &&
        !deliveryMoneyMoved(cart)
      )
        return service.mutate({
          ...input,
          zip: cart.shipping_address?.postal_code,
        })
      if (!(await deliveryAttemptsRetirable(container, sessions)))
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Payment is being processed for this window. Contact the store to change it.",
          "shopper_refusal",
        )
      if (sessions.length)
        await deletePaymentSessionsWorkflow(container).run({
          input: { ids: sessions.map((s: any) => s.id) },
        })
      // Retirement must succeed, and a fresh read must confirm no attempt remains,
      // before the immutable delivery binding can be replaced.
      const after = await deliveryCart(container, input.cart_id)
      if (
        after.completed_at ||
        after.payment_collection?.payment_sessions?.length
      )
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Payment changed. Refresh and try again.",
          "shopper_refusal",
        )
      await service.mutate({
        action: "reset",
        cart_id: input.cart_id,
        attempts_retired: true,
      })
      return service.mutate({
        ...input,
        zip: after.shipping_address?.postal_code,
      })
    },
    { timeout: 30 },
  )
}
