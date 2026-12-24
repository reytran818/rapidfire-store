import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { applyLabImportWorkflow } from "../../../../../workflows/lab-data/import-lab-data"
import { actorId, parseOrThrow } from "../../helpers"
import { ApplyBodySchema } from "../../validators"

// POST /admin/lab-data/import/apply  { import_id, rows: [row numbers to apply] }
// Re-validates the stored upload server-side and writes only rows that are
// still error-free.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(ApplyBodySchema, req.body)
  const { result } = await applyLabImportWorkflow(req.scope).run({
    input: {
      import_id: body.import_id,
      rows: [...new Set(body.rows)],
      actor_id: actorId(req),
    },
  })
  res.json({
    import_id: result.import_id,
    counts: result.counts,
    applied: result.applied.map((change) => ({
      row: change.row,
      product_id: change.product_id,
      created_profile: change.created,
      fields: Object.keys(change.after).filter(
        (key) => !["data_source", "updated_by", "lab_updated_at"].includes(key)
      ),
    })),
    skipped: result.skipped,
  })
}
