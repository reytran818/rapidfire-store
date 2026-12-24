import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import type { LabField } from "../../../../../../../lib/lab-data/types"
import { coaApplyWorkflow } from "../../../../../../../workflows/lab-data/coa-apply"
import { loadProducts } from "../../../../../../../workflows/lab-data/load-products"
import { prepareSingleEdit } from "../../../../../../../workflows/lab-data/prepare-edit"
import { actorId, appliedCoaProductIds, parseOrThrow, sendIssues, serializeProduct } from "../../../../helpers"
import { CoaApplyBodySchema } from "../../../validators"

// POST /admin/lab-data/coa/extractions/:id/apply
// Body: { product_id, values: { field: value }, acknowledge_critical? }
// Saves the values a staff member confirmed or edited in the review. They are
// validated like a hand edit and written with data_source "coa_ai".
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(CoaApplyBodySchema, req.body)
  const values = body.values as Partial<Record<LabField, unknown>>

  // Field-level problems come back as a list the review can highlight (the
  // workflow validates again, so no caller can skip this).
  const prepared = await prepareSingleEdit(req.scope, body.product_id, values)
  if (prepared.errors.length > 0) {
    sendIssues(res, "Some values need fixing.", prepared.errors, prepared.warnings)
    return
  }

  const { result } = await coaApplyWorkflow(req.scope).run({
    input: {
      extraction_id: req.params.id,
      product_id: body.product_id,
      values,
      actor_id: actorId(req),
      acknowledge_critical: body.acknowledge_critical ?? false,
    },
  })

  const [product] = await loadProducts(req.scope, [body.product_id])
  res.json({
    product: serializeProduct(product, { appliedCoa: await appliedCoaProductIds(req.scope, [product.id]) }),
    changes: prepared.changes,
    fields: result.fields,
    warnings: result.warnings,
  })
}
