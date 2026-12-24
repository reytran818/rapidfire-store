import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { prepareListingPhotosWorkflow } from "../../../../workflows/listing/prepare-photos"
import { parseOrThrow, PreparePhotosSchema } from "../validators"

// POST /admin/listing-assistant/photos {files: [{file_id, file_name}]}
// After POST /admin/uploads: re-encodes each photo (upright, no metadata,
// max 2048 px WEBP), stores the copy and deletes the original upload.
// Per-photo errors come back in the list. No AI involved.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(PreparePhotosSchema, req.body)
  const { result } = await prepareListingPhotosWorkflow(req.scope).run({ input: { files: body.files } })
  res.json({ photos: result })
}
