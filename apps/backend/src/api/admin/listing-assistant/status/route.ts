import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { aiModel, isAiEnabled } from "../../../../lib/ai/client"
import { monthStart } from "../../../../lib/ai/coa/budget"
import {
  budgetState,
  LISTING_MAX_CONCURRENT,
  LISTING_RATE_PER_HOUR,
  listingBudgetUsd,
  type LogRow,
} from "../../../../lib/ai/listing/budget"
import {
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_BATCH,
  MAX_PHOTOS_PER_PRODUCT,
} from "../../../../lib/ai/listing/images"
import { AI_DISABLED_MESSAGE, listingService } from "../../../../workflows/listing/shared"

// GET /admin/listing-assistant/status: is the assistant available, and how
// much of this month's listing budget is left. Safe to call with AI off.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const enabled = isAiEnabled()
  const now = new Date()
  const rows = (await listingService(req.scope).listListingGenerations(
    { created_at: { $gte: monthStart(now) } },
    { select: ["status", "cost_usd", "reserved_usd", "created_by", "created_at"], take: 100_000 }
  )) as unknown as LogRow[]
  res.json({
    enabled,
    feelings_enabled: enabled && Boolean(process.env.ANTHROPIC_API_KEY),
    message: enabled ? null : AI_DISABLED_MESSAGE,
    model: enabled ? aiModel("listing") : null,
    budget: budgetState(rows, now, listingBudgetUsd()),
    limits: {
      per_hour: LISTING_RATE_PER_HOUR,
      concurrent: LISTING_MAX_CONCURRENT,
      max_photo_bytes: MAX_PHOTO_BYTES,
      max_photos_per_product: MAX_PHOTOS_PER_PRODUCT,
      max_photos_per_batch: MAX_PHOTOS_PER_BATCH,
    },
  })
}
