import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { rollbackLabImportWorkflow } from "../../../../../../workflows/lab-data/import-lab-data"
import { actorId } from "../../../helpers"

// POST /admin/lab-data/import/:id/rollback
// Puts back the values the import replaced. A field edited after the import is
// left alone and reported as a conflict.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { result } = await rollbackLabImportWorkflow(req.scope).run({
    input: { import_id: req.params.id, actor_id: actorId(req) },
  })
  const report = result.report
  res.json({
    import_id: result.import_id,
    restored: report.filter((r) => r.outcome === "restore").length,
    profiles_removed: report.filter((r) => r.outcome === "delete_profile").length,
    skipped: report.filter((r) => r.outcome === "skip").length,
    conflicts: report.filter((r) => r.conflicts.length > 0),
    report,
  })
}
