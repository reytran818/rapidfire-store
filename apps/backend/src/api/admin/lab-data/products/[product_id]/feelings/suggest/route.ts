import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { suggestFeelingsWorkflow } from "../../../../../../../workflows/lab-data/suggest-feelings"
import { actorId, parseOrThrow } from "../../../../helpers"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(z.strictObject({ strain_type: z.string().trim().max(80).nullable().optional() }), req.body ?? {})
  const { result } = await suggestFeelingsWorkflow(req.scope).run({ input: { product_id: req.params.product_id, actor_id: actorId(req), strain_type: body.strain_type } })
  res.json(result)
}
