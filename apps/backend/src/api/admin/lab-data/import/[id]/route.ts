import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { STRAIN_MODULE } from "../../../../../modules/strain"
import type StrainModuleService from "../../../../../modules/strain/service"
import { serializeImport } from "../serialize"

// GET /admin/lab-data/import/:id: one import with its rows, applied changes
// and roll back report.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const service = req.scope.resolve<StrainModuleService>(STRAIN_MODULE)
  const record = await service.retrieveLabImport(req.params.id).catch(() => null)
  if (!record) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Import not found")
  }
  const ids = [record.applied_by, record.created_by, record.rolled_back_by].filter(Boolean) as string[]
  const users = ids.length
    ? await req.scope.resolve(Modules.USER).listUsers({ id: ids }, { select: ["id", "email"] })
    : []
  const emails = new Map(users.map((u) => [u.id, u.email]))
  res.json({
    import: {
      ...serializeImport(record, emails),
      preview: record.rows,
      changes: record.changes,
      rollback_report: record.rollback_report,
    },
  })
}
