import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { aiModel, isAiEnabled } from "../../../../../lib/ai/client"
import {
  budgetState,
  MAX_CONCURRENT_PER_ADMIN,
  monthlyBudgetUsd,
  monthStart,
  RATE_LIMIT_PER_HOUR,
  type LogRow,
} from "../../../../../lib/ai/coa/budget"
import { MAX_IMAGE_BYTES, MAX_PDF_BYTES } from "../../../../../lib/ai/coa/file-type"
import { strainService } from "../../../../../workflows/lab-data/coa-shared"
import { AI_DISABLED_MESSAGE } from "../../../../../workflows/lab-data/coa-extract"

// GET /admin/lab-data/coa/status: is the reader available, and how much of
// this month's AI budget is left. Safe to call when AI is off.
export async function GET(_req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const enabled = isAiEnabled()
  const now = new Date()
  const rows = (await strainService(_req.scope).listCoaExtractions(
    { created_at: { $gte: monthStart(now) } },
    { select: ["status", "cost_usd", "reserved_usd", "created_by", "created_at"], take: 100_000 }
  )) as unknown as LogRow[]
  res.json({
    enabled,
    message: enabled ? null : AI_DISABLED_MESSAGE,
    model: enabled ? aiModel("coa") : null,
    budget: budgetState(rows, now, monthlyBudgetUsd()),
    limits: {
      per_hour: RATE_LIMIT_PER_HOUR,
      concurrent: MAX_CONCURRENT_PER_ADMIN,
      max_pdf_bytes: MAX_PDF_BYTES,
      max_image_bytes: MAX_IMAGE_BYTES,
    },
  })
}
