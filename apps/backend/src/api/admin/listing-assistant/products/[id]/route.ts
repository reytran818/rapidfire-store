import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { productListingState } from "../../../../../workflows/listing/checklist"
import { warningsForRow } from "../../../../../workflows/listing/review"
import { serializeGeneration, userEmails } from "../../serialize"

// GET /admin/listing-assistant/products/:id: the latest listing-assistant
// draft saved to this product and, for drafts it created, the checklist of
// what staff must do before publishing. Read-only.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const state = await productListingState(req.scope, req.params.id)
  const emails = state.generation ? await userEmails(req.scope, [state.generation.created_by, state.generation.applied_by]) : new Map()
  res.json({
    product_status: state.product_status,
    generation: state.generation ? serializeGeneration(state.generation, emails) : null,
    warnings: state.generation ? warningsForRow(state.generation) : [],
    checklist: state.checklist,
  })
}
