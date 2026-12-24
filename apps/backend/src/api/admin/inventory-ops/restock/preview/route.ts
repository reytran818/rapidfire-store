import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { parseCsv, SheetParseError } from "../../../../../lib/lab-data/csv"
import { bufferToText, decodeUpload, looksLikeXlsx, UploadDecodeError } from "../../../../../lib/lab-data/encoding"
import { readXlsxGrid } from "../../../../../lib/lab-data/xlsx"
import { createPreview, previousApplyOf, sha256 } from "../../../../../lib/inventory/restock/service"
import { parseRestockGrid } from "../../../../../lib/inventory/restock/sheet"
import { actorId, parseOrThrow } from "../../helpers"
import { RestockPreviewSchema } from "../../validators"

// POST /admin/inventory-ops/restock/preview  { file_name, content, encoding, mode }
//   encoding "plain": CSV text; "gzip+base64": gzipped CSV; "base64": an .xlsx (or .csv) file.
// The route's 10mb JSON limit is set in src/api/middlewares.ts (this route only).
// Matches every row against live stock at "Rapidfire Warehouse" and returns the
// before/after table. Writes NO stock.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(RestockPreviewSchema, req.body)
  let parsed
  let fileType: "csv" | "xlsx"
  let digest: string
  try {
    const buffer = decodeUpload(body.content, body.encoding)
    digest = sha256(buffer)
    if (looksLikeXlsx(buffer)) {
      fileType = "xlsx"
      parsed = parseRestockGrid(await readXlsxGrid(buffer))
    } else {
      fileType = "csv"
      parsed = parseRestockGrid(parseCsv(bufferToText(buffer)))
    }
  } catch (error) {
    if (error instanceof SheetParseError || error instanceof UploadDecodeError) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, error.message)
    }
    throw error
  }
  const { import: record, plan } = await createPreview(req.scope, {
    file_name: body.file_name,
    file_type: fileType,
    sha256: digest,
    rows: parsed.rows,
    mode: body.mode,
    actor_id: actorId(req),
  })
  const previous = await previousApplyOf(req.scope, digest)
  res.json({
    import_id: record.id,
    file_name: record.file_name,
    mode: record.mode,
    counts: plan.counts,
    rows: plan.rows,
    items: plan.items,
    already_applied: previous ? { import_id: previous.id, applied_at: previous.applied_at } : null,
  })
}
