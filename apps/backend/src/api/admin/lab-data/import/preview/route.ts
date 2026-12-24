import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { parseCsv, SheetParseError } from "../../../../../lib/lab-data/csv"
import {
  bufferToText,
  decodeUpload,
  looksLikeXlsx,
  UploadDecodeError,
} from "../../../../../lib/lab-data/encoding"
import { parseSheet, type GridCell } from "../../../../../lib/lab-data/sheet"
import { readXlsxGrid } from "../../../../../lib/lab-data/xlsx"
import { previewLabImportWorkflow } from "../../../../../workflows/lab-data/import-lab-data"
import { actorId, parseOrThrow } from "../../helpers"
import { PreviewBodySchema } from "../../validators"

// POST /admin/lab-data/import/preview
// Body (JSON): { file_name, content, encoding }.
//   encoding "plain"       content is the CSV text
//   encoding "gzip+base64" content is the gzipped CSV, base64 encoded
//   encoding "base64"      content is an .xlsx (or .csv) file, base64 encoded
// The framework's default JSON body limit (100 kb) applies: it can only be
// raised from src/api/middlewares.ts, not from a route file.
// Returns the dry-run diff. No product or profile is written.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(PreviewBodySchema, req.body)

  let sheet
  let fileType: "csv" | "xlsx"
  try {
    const buffer = decodeUpload(body.content, body.encoding)
    let grid: GridCell[][]
    if (looksLikeXlsx(buffer)) {
      fileType = "xlsx"
      grid = await readXlsxGrid(buffer)
    } else {
      fileType = "csv"
      grid = parseCsv(bufferToText(buffer))
    }
    sheet = parseSheet(grid)
  } catch (error) {
    if (error instanceof SheetParseError || error instanceof UploadDecodeError) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, error.message)
    }
    throw error
  }

  const { result } = await previewLabImportWorkflow(req.scope).run({
    input: {
      file_name: body.file_name,
      file_type: fileType,
      sheet,
      actor_id: actorId(req),
    },
  })
  res.json(result)
}
