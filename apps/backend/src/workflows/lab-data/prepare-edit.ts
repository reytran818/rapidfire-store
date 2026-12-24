import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"
import { detectProductKind } from "../../lib/lab-data/product-kind"
import { buildChanges } from "../../lib/lab-data/diff"
import type { FieldChange, Issue, LabField, LabPatch } from "../../lib/lab-data/types"
import { validateLabInput } from "../../lib/lab-data/validate"
import { loadProducts, type LoadedProduct } from "./load-products"

export type PreparedEdit = {
  product: LoadedProduct
  patch: LabPatch
  changes: FieldChange[]
  errors: Issue[]
  warnings: Issue[]
}

// Validates one product's raw edit against what is stored. Used by the PATCH
// route (to return field-level problems) and again inside the workflow (so no
// caller can skip validation).
export async function prepareSingleEdit(
  container: MedusaContainer,
  productId: string,
  input: Partial<Record<LabField, unknown>>
): Promise<PreparedEdit> {
  const [product] = await loadProducts(container, [productId])
  if (!product) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Product ${productId} was not found`
    )
  }
  const result = validateLabInput(input, {
    kind: detectProductKind({
      categories: product.categories,
      productType: product.product_type,
    }),
    current: product.state,
  })
  return {
    product,
    patch: result.patch,
    changes: buildChanges(product.state, result.patch),
    errors: result.errors,
    warnings: result.warnings,
  }
}
