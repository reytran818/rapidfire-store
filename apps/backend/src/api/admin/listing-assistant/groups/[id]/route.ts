import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { settleStaleListingRows } from "../../../../../workflows/listing/generate-listing"
import { serializeGroupRun } from "../../../../../workflows/listing/group-photos"
import { loadGeneration } from "../../../../../workflows/listing/shared"

// GET /admin/listing-assistant/groups/:id: a bulk grouping run, polled by the
// admin until it is no longer "running". A run stuck past the stale window is
// closed as failed.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  let row = await loadGeneration(req.scope, req.params.id)
  if (row.kind !== "group_run") {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Grouping ${req.params.id} was not found`)
  }
  if ((await settleStaleListingRows(req.scope, [row])).length) {
    row = await loadGeneration(req.scope, req.params.id)
  }
  res.json({ run: serializeGroupRun(row) })
}
