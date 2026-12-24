import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../lib/affiliate/http"
import { screenPostCopy } from "../../../../lib/content-feed/post-check"
import { loadContentFeed } from "../../../../lib/content-feed/load"

const Body = z
  .object({
    text: z.string().min(1).max(2000),
    product_id: z.string().trim().min(1).max(80).optional(),
    recent_days: z.number().int().min(1).max(365).default(30),
  })
  .strict()

// POST /admin/content/compliance-check { text, product_id?, recent_days? }
// A dry run: the strict California copy screen over a draft post (blocks and flags, as the listing assistant and the
// testimonial form use), plus a check that "new" claims match the store's own dates. With `product_id` the product's
// brand and title are masked as names and its `new_since` decides the newness claim. Nothing is stored or sent.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseOrThrow(Body, req.body)
  let product: { new_since: string | null; in_stock: boolean | null } | undefined
  let names: string[] = []
  let title: string | null = null
  if (body.product_id) {
    // Read-only: query.graph, module list calls and raw selects open no guarded transaction (exercised by lib/content-feed/__tests__/read-only.integration.spec.ts).
    const item = (await loadContentFeed(req.scope, { productId: body.product_id, offset: 0, limit: 1 })).items[0]
    if (!item) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Published product not found")
    product = { new_since: item.new_since, in_stock: item.in_stock }
    names = [item.brand, ...item.categories].filter((n): n is string => !!n)
    title = item.title
  }
  res.json({ screening: screenPostCopy(body.text, { names, title, product, recentDays: body.recent_days }) })
}
