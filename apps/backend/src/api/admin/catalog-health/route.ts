import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { evaluateCatalogHealth, HEALTH_FLAGS, HEALTH_STATUSES } from "../../../lib/catalog-health/evaluate"
import { loadHealthProducts } from "../../../lib/catalog-health/load"
import { parseOrThrow } from "../inventory-ops/helpers"

const QuerySchema = z.object({
  flag: z.enum(HEALTH_FLAGS).optional(),
  // published (default) is the live catalog; draft is the readiness view of what is not live yet.
  status: z.enum(HEALTH_STATUSES).default("published"),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

// GET /admin/catalog-health?status=&flag=&offset=&limit=   (catalog.view, read-only)
// `status` = published (default) or draft / proposed / rejected: the same flags judged for that status, so a draft's
// readiness is the report's answer, not a separate list. `published_with_issues` is null unless published was judged.
// One report for the catalog manager: counts by status (published / draft / ...), then for the PUBLISHED products the
// flags no_thumbnail, image_missing_alt, no_sizes, size_missing_price, size_no_stock, size_no_stock_level, size_pool_short (the shared pool holds some stock, but too little for that size),
// not_in_sales_channel, no_description, no_brand,
// no_category, lab_not_certificate_backed and effects_ai_suggested. Only products with at least one flag are listed;
// `summary` counts each flag over all published products. Every rule is shared with the publish checklist, the Lab data
// page and the Low stock page (lib/catalog-health/rules.ts): certificate backing with a potency number, the base USD
// price (sale lists do not count), and each size judged against the warehouse level exactly as the Low stock page is.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const q = parseOrThrow(QuerySchema, req.query)
  const report = evaluateCatalogHealth(await loadHealthProducts(req.scope), { status: q.status })
  const matching = q.flag ? report.items.filter((item) => item.flags.includes(q.flag as never)) : report.items
  res.json({
    counts: report.counts,
    status: report.status,
    checked: report.checked,
    with_issues: report.with_issues,
    published_checked: report.published_checked,
    published_with_issues: report.published_with_issues,
    summary: report.summary,
    count: matching.length,
    offset: q.offset,
    limit: q.limit,
    items: matching.slice(q.offset, q.offset + q.limit),
  })
}
