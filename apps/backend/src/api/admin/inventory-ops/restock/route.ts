import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ledgerService } from "../../../../lib/inventory/module"
import { parseOrThrow } from "../helpers"
import { HistoryQuerySchema } from "../validators"
import { serializeImport } from "./serialize"

// GET /admin/inventory-ops/restock?offset=&limit=   import history, newest first
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(HistoryQuerySchema, req.query)
  const [rows, count] = await ledgerService(req.scope).listAndCountStockImports(
    {},
    { skip: q.offset, take: q.limit, order: { created_at: "DESC" }, select: ["id", "file_name", "file_type", "mode", "status", "summary", "created_by", "created_at", "applied_by", "applied_at", "rolled_back_by", "rolled_back_at", "rollback"] }
  )
  res.json({ imports: rows.map((r) => serializeImport(r)), count, offset: q.offset, limit: q.limit })
}
