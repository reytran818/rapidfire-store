import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { STRAIN_MODULE } from "../../../../modules/strain"
import type StrainModuleService from "../../../../modules/strain/service"
import { parseOrThrow } from "../helpers"
import { HistoryQuerySchema } from "../validators"
import { serializeImport } from "./serialize"

// GET /admin/lab-data/import: import history (applied and rolled back), newest first.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const query = parseOrThrow(HistoryQuerySchema, req.query)
  const service = req.scope.resolve<StrainModuleService>(STRAIN_MODULE)
  const [imports, count] = await service.listAndCountLabImports(
    { status: ["applied", "rolled_back", "applying", "failed"] },
    {
      select: [
        "id",
        "file_name",
        "file_type",
        "status",
        "created_by",
        "applied_by",
        "applied_at",
        "rolled_back_by",
        "rolled_back_at",
        "counts",
        "created_at",
      ],
      order: { created_at: "DESC" },
      skip: query.offset,
      take: query.limit,
    }
  )

  const userIds = [
    ...new Set(
      imports.flatMap((i) => [i.applied_by, i.created_by, i.rolled_back_by]).filter(Boolean)
    ),
  ] as string[]
  const users = userIds.length
    ? await req.scope.resolve(Modules.USER).listUsers({ id: userIds }, { select: ["id", "email"] })
    : []
  const emails = new Map(users.map((u) => [u.id, u.email]))

  res.json({
    imports: imports.map((record) => serializeImport(record, emails)),
    count,
    offset: query.offset,
    limit: query.limit,
  })
}
