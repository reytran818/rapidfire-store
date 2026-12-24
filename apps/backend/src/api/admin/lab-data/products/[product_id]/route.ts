import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import type { LabField } from "../../../../../lib/lab-data/types"
import { loadProducts } from "../../../../../workflows/lab-data/load-products"
import { prepareSingleEdit } from "../../../../../workflows/lab-data/prepare-edit"
import { updateLabDataWorkflow } from "../../../../../workflows/lab-data/update-lab-data"
import { actorId, appliedCoaProductIds, parseOrThrow, sendIssues, serializeProduct } from "../../helpers"
import { LabFieldsBodySchema } from "../../validators"

// GET /admin/lab-data/products/:product_id
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const [product] = await loadProducts(req.scope, [req.params.product_id])
  if (!product) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Product not found")
  }
  res.json({ product: serializeProduct(product, { appliedCoa: await appliedCoaProductIds(req.scope, [product.id]) }) })
}

// PATCH /admin/lab-data/products/:product_id
// Body: any of the lab fields. Omitted or "" = leave alone, null or "CLEAR" = erase.
export async function PATCH(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(LabFieldsBodySchema, req.body)
  const productId = req.params.product_id

  const prepared = await prepareSingleEdit(req.scope, productId, body as Partial<Record<LabField, unknown>>)
  if (prepared.errors.length > 0) {
    sendIssues(res, "Some values need fixing.", prepared.errors, prepared.warnings)
    return
  }

  const { result } = await updateLabDataWorkflow(req.scope).run({
    input: {
      product_id: productId,
      values: body as Partial<Record<LabField, unknown>>,
      actor_id: actorId(req),
    },
  })

  const [product] = await loadProducts(req.scope, [productId])
  res.json({
    product: serializeProduct(product, { appliedCoa: await appliedCoaProductIds(req.scope, [product.id]) }),
    changes: prepared.changes,
    warnings: result.warnings,
  })
}
