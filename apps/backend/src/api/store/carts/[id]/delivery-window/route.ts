import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import {
  availableWindows,
  publicHold,
} from "../../../../../lib/delivery/availability"
import { deliveryCart } from "../../../../../lib/delivery/guard"
import { mutateDeliveryWorkflow } from "../../../../../workflows/delivery/mutate"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  res.setHeader("Cache-Control", "no-store")
  const cart = await deliveryCart(req.scope, req.params.id)
  res.json(
    await availableWindows(
      req.scope,
      cart.shipping_address?.postal_code ?? "",
      cart.id,
    ),
  )
}
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const parsed = z
    .object({ start: z.string().datetime() })
    .strict()
    .safeParse(req.body)
  if (!parsed.success)
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Choose a valid delivery window.",
      "shopper_refusal",
    )
  const body = parsed.data
  const { result } = await mutateDeliveryWorkflow(req.scope).run({
    input: { action: "reserve", cart_id: req.params.id, start: body.start },
  })
  res.json({ selected: publicHold(result) })
}
export async function DELETE(req: MedusaRequest, res: MedusaResponse) {
  await mutateDeliveryWorkflow(req.scope).run({
    input: { action: "release", cart_id: req.params.id },
  })
  res.json({ selected: null })
}
