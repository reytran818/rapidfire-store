import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { buildTemplateCsv } from "../../../../lib/lab-data/template"
import { loadProducts } from "../../../../workflows/lab-data/load-products"
import { appliedCoaProductIds, parseOrThrow, serializeProduct } from "../helpers"
import { filterProducts } from "../products/filter"
import { TemplateQuerySchema } from "../validators"

// GET /admin/lab-data/template.csv?prefill=true|false&category=&missing=
// Columns are exactly what POST /admin/lab-data/import/preview reads.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const query = parseOrThrow(TemplateQuerySchema, req.query)
  const all = await loadProducts(req.scope)
  const applied = await appliedCoaProductIds(req.scope, all.map((p) => p.id))
  const rows = all.map((p) => serializeProduct(p, { appliedCoa: applied }))
  const ids = new Set(
    filterProducts(
      // Merch and accessories have no potency, so they are left out.
      rows.filter((row) => row.completeness.applicable),
      all,
      { category: query.category, missing: query.missing }
    ).map((row) => row.product_id)
  )
  const wanted = all
    .filter((product) => ids.has(product.id))
    .sort(
      (a, b) =>
        (a.categories[0] ?? "").localeCompare(b.categories[0] ?? "") ||
        a.title.localeCompare(b.title)
    )
  const csv = buildTemplateCsv(wanted, { prefill: query.prefill })
  const name = query.prefill ? "lab-data-current.csv" : "lab-data-template.csv"
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", `attachment; filename="${name}"`)
  res.setHeader("Cache-Control", "no-store")
  res.send(csv)
}
