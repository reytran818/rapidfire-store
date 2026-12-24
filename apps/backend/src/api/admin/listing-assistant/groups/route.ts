import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { serializeGroupRun, startListingGroupRun } from "../../../../workflows/listing/group-photos"
import { loadGeneration } from "../../../../workflows/listing/shared"
import { actorId, GroupPhotosSchema, parseOrThrow } from "../validators"

// POST /admin/listing-assistant/groups {photos, batch_id?, use_ai, idempotency_key?}
// Bulk upload: suggests which photos show the same product. Answers at once
// (202) with a "running" grouping run; the work (and any label scan) runs in
// the background and the admin polls GET .../groups/:id. A retry with the
// same idempotency_key returns the same run. Writes nothing but log rows.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(GroupPhotosSchema, req.body)
  const started = await startListingGroupRun(req.scope, {
    photos: body.photos,
    batch_id: body.batch_id ?? null,
    use_ai: body.use_ai,
    actor_id: actorId(req),
    idempotency_key: body.idempotency_key ?? null,
  })
  res.status(202).json({ run: serializeGroupRun(await loadGeneration(req.scope, started.id)) })
}
