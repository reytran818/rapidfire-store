import type { MedusaStoreRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { getRateLimitStore } from "../../../lib/rate-limit/store"
import { admitCatalogRead, CATALOG_SUMMARY_BUDGET } from "../../../lib/catalog-cards/admission"
import { catalogSummaryWorkflow } from "../../../workflows/catalog-summary"

// Public catalog aggregates for static pages. The publishable key supplies the same single sales channel as
// /store/products inventory hydration. No shopper, order, cookie or request-supplied channel is read.
export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  const regionId = req.query.region_id
  const days = Number(req.query.window_days ?? 30)
  const channels = req.publishable_key_context?.sales_channel_ids ?? []
  if (typeof regionId !== "string" || !/^reg_[a-zA-Z0-9]+$/.test(regionId)
    || !Number.isInteger(days) || days < 1 || days > 365 || channels.length !== 1) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "A region and a single publishable-key sales channel are required")
  }
  res.setHeader("Cache-Control", "private, no-store")
  // Bound expensive aggregate reads together; static storefront fetches retain the existing catalog tags.
  // Per-address budget, then the public budget; the storefront server's own reads have their own (admission.ts).
  if (!(await admitCatalogRead(req, "catalog-summary", CATALOG_SUMMARY_BUDGET, getRateLimitStore()))) {
    res.setHeader("Retry-After", "30")
    res.status(429).json({ message: "Too many requests" })
    return
  }
  const { result } = await catalogSummaryWorkflow(req.scope).run({
    input: { region_id: regionId, sales_channel_id: channels[0], window_days: days },
  })
  res.json(result)
}
