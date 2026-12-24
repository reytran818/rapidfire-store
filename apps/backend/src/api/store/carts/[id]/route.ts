import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { UpdateCartWorkflowInputDTO } from "@medusajs/framework/types"
import { refetchCart } from "@medusajs/medusa/api/store/carts/helpers"
import { updateStoreCartWorkflow } from "../../../../workflows/store-carts/customer-binding"

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.json({ cart: await refetchCart(req.params.id, req.scope, req.queryConfig.fields) })
}

export async function POST(req: AuthenticatedMedusaRequest<UpdateCartWorkflowInputDTO>, res: MedusaResponse) {
  await updateStoreCartWorkflow(req.scope).run({
    input: { cart: { ...req.validatedBody, id: req.params.id }, actor_id: req.auth_context?.actor_id },
  })
  res.status(200).json({ cart: await refetchCart(req.params.id, req.scope, req.queryConfig.fields) })
}
