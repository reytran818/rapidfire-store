import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { FeelingsInputSchema } from "../../../../../../../lib/ai/feelings/schema"
import { suggestFeelingsWorkflow } from "../../../../../../../workflows/lab-data/suggest-feelings"
import { actorId, parseOrThrow } from "../../../../validators"

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const facts = parseOrThrow(FeelingsInputSchema, req.body)
  const { result } = await suggestFeelingsWorkflow(req.scope).run({ input: { generation_id: req.params.id, actor_id: actorId(req), facts } })
  res.json(result)
}
