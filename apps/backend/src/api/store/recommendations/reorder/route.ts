import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { isValidId, requireCustomerId, requireSalesChannelIds, setPrivateNoStore } from "../../../../lib/recommendations/http"
import { reorderIntoCart } from "../../../../lib/recommendations/reorder"

// POST /store/recommendations/reorder { order_id, cart_id? }
// Signed-in customers only, and only for their own orders. Adds the
// still-available lines of the order to the customer's current cart through
// Medusa's addToCartWorkflow and reports what it skipped.
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  setPrivateNoStore(res)
  const channels = requireSalesChannelIds(req)
  const customerId = await requireCustomerId(req, res)
  const body = (req.body ?? {}) as { order_id?: unknown; cart_id?: unknown }
  if (!isValidId(body.order_id)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "order_id is required")
  }
  if (body.cart_id !== undefined && body.cart_id !== null && !isValidId(body.cart_id)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "cart_id is not valid")
  }
  const result = await reorderIntoCart(req.scope, {
    customer_id: customerId,
    order_id: body.order_id,
    cart_id: (body.cart_id as string | null | undefined) ?? null,
    sales_channel_ids: channels,
  })
  res.json(result)
}
