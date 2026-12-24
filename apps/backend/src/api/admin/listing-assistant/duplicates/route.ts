import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { findDuplicates } from "../../../../lib/ai/listing/duplicates"
import { catalogFor } from "../../../../workflows/listing/review"
import { DuplicatesSchema, parseOrThrow } from "../validators"

// POST /admin/listing-assistant/duplicates {title, handle, brand_slug}
// Re-checks "does this product exist already?" while staff edit a draft.
// Read-only.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(DuplicatesSchema, req.body)
  const { products } = await catalogFor(req.scope)
  res.json({
    duplicates: findDuplicates({ title: body.title, handle: body.handle, brand_slug: body.brand_slug ?? null }, products),
  })
}
