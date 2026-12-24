import { completeCartWorkflow } from "@medusajs/medusa/core-flows"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { assertNoOversoldReservation } from "../../lib/inventory/cart-pool-stock"
import { reportOversoldOrder } from "../../lib/inventory/oversold-order"

// Two more completeCartWorkflow hooks (each hook takes ONE handler; the validate hook is validate-age.ts and the only
// place checkout guards are added). Both are declared by Medusa but marked @ignore in its typings, so the typed `hooks`
// object does not list them: they are listed in src/lib/medusa-upgrade-touchpoints.ts to be re-checked on an upgrade.
//
//  - beforePaymentAuthorization runs after the cart's order and reservations exist and before the payment is
//    authorized: an unpaid cart that left a shared pool below zero is refused here, and the workflow's compensation
//    removes the order and the reservation. This closes the window between the validate hook's read and the reservation.
//  - orderCreated runs once the order is placed (never on a replay: Medusa returns the existing order earlier): staff are
//    alerted when the order left a pool below zero, with the order id, and a record is left on the order.
type Handler = (input: any, context: { container: any }) => unknown
const hooks = completeCartWorkflow.hooks as unknown as Record<string, (handler: Handler) => void>

hooks.beforePaymentAuthorization(async ({ input }, { container }) => {
  await assertNoOversoldReservation(container, input.id)
})

hooks.orderCreated(async ({ order_id, cart_id }, { container }) => {
  // The order exists and may be paid: nothing here may throw. The 15-minute job repairs a failure.
  try {
    await reportOversoldOrder(container, order_id, { cartId: cart_id })
  } catch (error) {
    ;(container.resolve(ContainerRegistrationKeys.LOGGER) as { warn(m: string): void }).warn(
      `[pool-stock] could not check order ${order_id} for oversold pools: ${(error as Error).message}; the 15-minute job will retry`
    )
  }
})
