import type { MedusaRequest, MiddlewareRoute } from "@medusajs/framework/http"
import { cryptoCartLock } from "../../modules/crypto-payment/lib/cart-lock"
import { FixedWindowLimiter, rateLimit } from "../rate-limit"
import { deliveryAttemptLockKey } from "./reselection"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { bindDeliveryPaymentWorkflow } from "../../workflows/delivery/mutate"

export async function withDeliveryPayment<T>(
  req: MedusaRequest,
  source: "collection" | "session" | "cart" | "submission",
  job: () => Promise<T>,
): Promise<T> {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  let cartId: string | undefined
  if (source === "cart") cartId = (req.body as { cart_id?: string })?.cart_id
  else if (source === "collection") {
    const { data } = await query.graph({
      entity: "payment_collection",
      fields: ["id", "cart.id"],
      filters: { id: req.params.id },
    })
    cartId = data[0]?.cart?.id
  } else {
    const { data } = await query.graph({
      entity: "payment_session",
      fields: ["id", "payment_collection.cart.id"],
      filters: { id: req.params.id },
    })
    cartId = data[0]?.payment_collection?.cart?.id
  }
  if (!cartId) return job()
  return req.scope.resolve(Modules.LOCKING).execute(
    deliveryAttemptLockKey(cartId),
    async () => {
      // Hash submission must stay available for historical and expired holds.
      // It verifies payment; it neither initiates nor changes a delivery promise.
      if (source !== "submission")
        await bindDeliveryPaymentWorkflow(req.scope).run({
          input: { cart_id: cartId },
        })
      // Await the provider handler itself, even if its client disconnects.
      return job()
    },
    { timeout: 30 },
  )
}

const holdLimiter = new FixedWindowLimiter(
  60_000,
  20,
  10_000,
  "delivery-hold",
  "closed",
)
export const deliveryRoutes: MiddlewareRoute[] = [
  {
    methods: ["POST", "DELETE"],
    matcher: "/store/carts/:id/delivery-window",
    middlewares: [
      cryptoCartLock,
      rateLimit([{ limiter: holdLimiter, key: (req) => req.params.id }]),
    ],
  },
]
