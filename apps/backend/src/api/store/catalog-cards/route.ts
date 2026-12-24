import type { MedusaStoreRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { getRateLimitStore } from "../../../lib/rate-limit/store"
import { admitCatalogRead, CATALOG_CARDS_BUDGET } from "../../../lib/catalog-cards/admission"
import { catalogCardsWorkflow } from "../../../workflows/catalog-cards"

// The card facts of the published products of a listing (the whole catalog, or one category), a page at a time
// (`offset`, `limit` up to 500, ordered by id; `count` is the listing's size), for
// the static store, category and brand pages (storefront lib/data/catalog.ts). It replaces a crawl of
// /store/products?limit=100 pages, each carrying the full price objects and every category's metadata. Same
// publication, sales channel (the publishable key's single channel), anonymous region pricing and whole-line stock
// rules as /store/products; public fields only (lib/catalog-cards/cards.ts). No shopper, cookie or request-supplied
// channel is read.
export async function GET(req: MedusaStoreRequest, res: MedusaResponse) {
  const regionId = req.query.region_id
  const categoryId = req.query.category_id
  const channels = req.publishable_key_context?.sales_channel_ids ?? []
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset)
  const limit = req.query.limit === undefined ? 500 : Number(req.query.limit)
  if (!Number.isInteger(offset) || offset < 0 || offset > 100_000 || !Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "offset must be a whole number from 0 and limit from 1 to 500")
  }
  if (typeof regionId !== "string" || !/^reg_[a-zA-Z0-9]+$/.test(regionId)
    || (categoryId !== undefined && (typeof categoryId !== "string" || !/^pcat_[a-zA-Z0-9]+$/.test(categoryId)))
    || channels.length !== 1) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "A region, an optional category and a single publishable-key sales channel are required")
  }
  res.setHeader("Cache-Control", "private, no-store")
  // Static storefront renders read this through the tagged data cache; bound the uncached reads together.
  // Per-address budget, then the public budget; the storefront server's own reads have their own (admission.ts).
  if (!(await admitCatalogRead(req, "catalog-cards", CATALOG_CARDS_BUDGET, getRateLimitStore()))) {
    res.setHeader("Retry-After", "30")
    res.status(429).json({ message: "Too many requests" })
    return
  }
  const { result } = await catalogCardsWorkflow(req.scope).run({
    input: { region_id: regionId, sales_channel_id: channels[0], offset, limit, ...(categoryId ? { category_id: categoryId } : {}) },
  })
  res.json(result)
}
