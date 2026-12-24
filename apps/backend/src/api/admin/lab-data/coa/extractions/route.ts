import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { startCoaExtraction } from "../../../../../workflows/lab-data/coa-extract"
import { loadCoaRow, strainService, type CoaRow } from "../../../../../workflows/lab-data/coa-shared"
import { actorId, parseOrThrow } from "../../helpers"
import { serializeCoaRow, userEmails } from "../serialize"
import { CoaExtractBodySchema, CoaListQuerySchema } from "../validators"

// GET /admin/lab-data/coa/extractions: recent certificate readings (the log).
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const query = parseOrThrow(CoaListQuerySchema, req.query)
  const [rows, count] = (await strainService(req.scope).listAndCountCoaExtractions(
    {},
    { order: { created_at: "DESC" }, skip: query.offset, take: query.limit }
  )) as unknown as [CoaRow[], number]
  const emails = await userEmails(req.scope, rows.flatMap((r) => [r.created_by, r.applied_by]))
  res.json({
    extractions: rows.map((row) => serializeCoaRow(row, emails, false)),
    count,
    offset: query.offset,
    limit: query.limit,
  })
}

// POST /admin/lab-data/coa/extractions {file_id, file_name?, product_id?, idempotency_key?}
// Starts reading an uploaded certificate with Claude and answers at once
// (202) with the "running" reading; the admin polls GET .../extractions/:id
// for the result (preview, and product suggestions in bulk mode). A retry
// with the same idempotency_key returns the same reading instead of starting
// (and paying for) a second one. Nothing is written to the product; saving is
// POST .../extractions/:id/apply.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(CoaExtractBodySchema, req.body)
  const started = await startCoaExtraction(req.scope, {
    file_id: body.file_id,
    file_name: body.file_name ?? null,
    product_id: body.product_id ?? null,
    actor_id: actorId(req),
    idempotency_key: body.idempotency_key ?? null,
  })
  const row = await loadCoaRow(req.scope, started.extraction_id)
  res.status(202).json({ extraction: serializeCoaRow(row), created: started.created })
}
