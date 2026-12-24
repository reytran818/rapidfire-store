import { requireSearchChannels } from "../../../../lib/search/channel-scope"
import type { MedusaResponse, MedusaStoreRequest } from "@medusajs/framework/http"
import { brandExists } from "../../../../lib/search/brand-exists"
import { createSearchDb } from "../../../../lib/search/service-db"

// GET /store/smart-search/brand-exists?slug=  ->  { exists: boolean }
//
// Existence only (no counts, no names): does a published product in the key's sales channels carry the brand?
// The storefront middleware asks it to answer an unknown /brands/<slug> with a real 404. One indexed lookup.
export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  const salesChannelIds = requireSearchChannels(req.publishable_key_context?.sales_channel_ids)
  const exists = await brandExists(
    createSearchDb(req.scope),
    (req.query as Record<string, unknown>).slug,
    salesChannelIds
  )
  res.setHeader("Cache-Control", "private, no-store")
  res.json({ exists })
}
