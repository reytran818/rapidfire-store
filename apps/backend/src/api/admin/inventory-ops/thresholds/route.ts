import { loadCatalogIndex } from "../../../../lib/inventory/restock/catalog-index"
import { dbOf, warehouseId } from "../../../../lib/inventory/settle"
import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../helpers"

const BodySchema = z
  .object({
    product_id: z.string().trim().min(1).max(80).optional(),
    variant_id: z.string().trim().min(1).max(80).optional(),
    // null clears the setting (falls back to the product, then the store default).
    threshold: z.number().multipleOf(0.5).min(0).max(1_000_000).nullable(),
  })
  .refine((b) => !!b.product_id !== !!b.variant_id, { message: "Send exactly one of product_id and variant_id." })

// POST /admin/inventory-ops/thresholds { product_id | variant_id, threshold: number | null }
// Writes metadata.low_stock_threshold (the key the old app's import already used).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(BodySchema, req.body)
  if (body.threshold !== null && !Number.isInteger(body.threshold)) {
    const db = dbOf(req.scope)
    const index = await loadCatalogIndex(db, await warehouseId(db) ?? "")
    const weighted = index.items.some((item) => item.stock_unit === "half_gram" && item.variants.some((variant) =>
      body.product_id ? variant.product_id === body.product_id : variant.variant_id === body.variant_id))
    if (!weighted) throw new MedusaError(MedusaError.Types.INVALID_DATA, "Pack stock alert levels must be whole units.")
  }
  const products = req.scope.resolve(Modules.PRODUCT) as {
    retrieveProduct(id: string, cfg?: object): Promise<{ id: string; metadata?: Record<string, unknown> | null }>
    updateProducts(id: string, data: object): Promise<unknown>
    retrieveProductVariant(id: string, cfg?: object): Promise<{ id: string; metadata?: Record<string, unknown> | null }>
    updateProductVariants(id: string, data: object): Promise<unknown>
  }
  try {
    if (body.product_id) {
      const current = await products.retrieveProduct(body.product_id, { select: ["id", "metadata"] })
      await products.updateProducts(body.product_id, { metadata: { ...(current.metadata ?? {}), low_stock_threshold: body.threshold } })
    } else {
      const current = await products.retrieveProductVariant(body.variant_id as string, { select: ["id", "metadata"] })
      await products.updateProductVariants(body.variant_id as string, {
        metadata: { ...(current.metadata ?? {}), low_stock_threshold: body.threshold },
      })
    }
  } catch (error) {
    if ((error as { type?: string }).type === "not_found") throw new MedusaError(MedusaError.Types.NOT_FOUND, "Not found.")
    throw error
  }
  res.json({ ok: true, threshold: body.threshold })
}
