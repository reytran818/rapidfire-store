import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import {
  loadCoaRow,
  previewForRow,
  suggestionsForRow,
} from "../../../../../../workflows/lab-data/coa-shared"
import { settleStaleCoaRows } from "../../../../../../workflows/lab-data/coa-extract"
import { parseOrThrow } from "../../../helpers"
import { serializeCoaRow, userEmails } from "../../serialize"
import { CoaPreviewQuerySchema } from "../../validators"

// GET /admin/lab-data/coa/extractions/:id?product_id=
// The reading, plus a fresh preview against the given product (bulk review
// picks the product after the read). The admin polls this while the reading
// is "running". Read-only, except that a reading stuck past the stale window
// is closed as failed.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const query = parseOrThrow(CoaPreviewQuerySchema, req.query)
  let row = await loadCoaRow(req.scope, req.params.id)
  if ((await settleStaleCoaRows(req.scope, [row])).length) {
    row = await loadCoaRow(req.scope, req.params.id)
  }
  const emails = await userEmails(req.scope, [row.created_by, row.applied_by])
  const productId = query.product_id ?? row.product_id ?? null
  const preview = row.status === "succeeded" || row.status === "applied"
    ? await previewForRow(req.scope, row, productId)
    : null
  const suggestions = preview && !productId ? await suggestionsForRow(req.scope, row) : []
  res.json({ extraction: serializeCoaRow(row, emails), preview, suggestions })
}
