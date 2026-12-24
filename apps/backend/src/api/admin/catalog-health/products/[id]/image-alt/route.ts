import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { listProductImageAlts, prepareImageAlts, setImageAltWorkflow } from "../../../../../../workflows/catalog-health/set-image-alt"
import { parseOrThrow, withReviewErrors } from "../../../../listing-assistant/validators"

const BodySchema = z.strictObject({
  images: z.array(z.strictObject({ id: z.string().trim().min(1).max(100), alt: z.string().max(400).nullable() })).min(1).max(50),
  acknowledge_flags: z.boolean().default(false),
})

// GET  /admin/catalog-health/products/:id/image-alt   (catalog.view)  the photos and their alt text
// POST /admin/catalog-health/products/:id/image-alt   (catalog.edit)   { images: [{ id, alt }], acknowledge_flags? }
// Staff-typed alt text, screened like other staff copy. An empty alt clears it. This is what clears the
// `image_missing_alt` flag of the catalog health report and the publish checklist's photo step.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.json({ images: await listProductImageAlts(req.scope, req.params.id) })
}

export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(BodySchema, req.body)
  const input = { product_id: req.params.id, images: body.images, acknowledge_flags: body.acknowledge_flags }
  await withReviewErrors(res, async () => {
    // Dry run first so compliance problems keep their details; the workflow validates again before writing.
    await prepareImageAlts(req.scope, input)
    const { result } = await setImageAltWorkflow(req.scope).run({ input })
    res.json({ updated: result.updated, images: await listProductImageAlts(req.scope, req.params.id) })
  })
}
