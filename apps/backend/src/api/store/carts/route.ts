import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { CreateCartWorkflowInputDTO } from "@medusajs/framework/types"
import { refetchCart } from "@medusajs/medusa/api/store/carts/helpers"
import { createStoreCartWorkflow } from "../../../workflows/store-carts/customer-binding"

export async function POST(req: AuthenticatedMedusaRequest<CreateCartWorkflowInputDTO>, res: MedusaResponse) {
  const { result } = await createStoreCartWorkflow(req.scope).run({
    input: { cart: req.validatedBody, actor_id: req.auth_context?.actor_id },
  })
  res.status(200).json({ cart: await refetchCart(result.id, req.scope, req.queryConfig.fields) })
}
