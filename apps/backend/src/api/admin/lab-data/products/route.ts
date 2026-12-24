import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { loadProducts, loadProductStock, type LoadedProduct } from "../../../../workflows/lab-data/load-products"
import { appliedCoaProductIds, parseOrThrow, serializeProduct } from "../helpers"
import { ListProductsQuerySchema } from "../validators"
import { completenessOf, filterLoaded, inStatus, summariseCompleteness, summaryStatus } from "./filter"

function categoriesOf(all: LoadedProduct[]) {
  const categories = new Map<string, { id: string; name: string; handle: string; count: number }>()
  for (const product of all) {
    product.category_ids.forEach((id, i) => {
      const entry = categories.get(id) ?? {
        id,
        name: product.categories[i],
        handle: product.category_handles[i],
        count: 0,
      }
      entry.count += 1
      categories.set(id, entry)
    })
  }
  return [...categories.values()].sort((a, b) => a.name.localeCompare(b.name))
}

// GET /admin/lab-data/products?q=&handle=&category=&missing=thc|effects|terpenes|coa&status=&offset=&limit=
// `status` (published|draft|proposed|rejected|all) filters the list too. The `summary` always covers one status: the
// requested one, else published (the live catalog), and says which in `summary_status`.
// `handle` loads only that product (a per-question lookup does not read the catalog). Without it the whole
// catalog is read once for the summary and category counts, but only the requested page is serialised.
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const query = parseOrThrow(ListProductsQuerySchema, req.query)
  const all = await loadProducts(req.scope, undefined, { inventory: false, ...(query.handle ? { handle: query.handle } : {}) })

  const applied = await appliedCoaProductIds(
    req.scope,
    all.map((p) => p.id)
  )
  const filtered = filterLoaded(all, query, applied)
  const page = await loadProductStock(req.scope, filtered.slice(query.offset, query.offset + query.limit))
  const scope = summaryStatus(query.status)
  res.json({
    products: page.map((p) => serializeProduct(p, { appliedCoa: applied })),
    count: filtered.length,
    offset: query.offset,
    limit: query.limit,
    summary_status: scope,
    summary: summariseCompleteness(all.filter((p) => inStatus(p, scope)).map((p) => completenessOf(p, applied))),
    categories: categoriesOf(all),
  })
}
