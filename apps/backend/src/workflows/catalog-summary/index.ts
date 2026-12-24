import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { ContainerRegistrationKeys, MedusaError, QueryContext } from "@medusajs/framework/utils"
import { readAllPages } from "../../lib/catalog-health/paging"
import { summarizeCatalog, type SummaryProduct } from "../../lib/catalog-summary/summary"
import { variantAvailability } from "../../lib/deals/catalog"
import type { QueryLike } from "../../lib/recommendations/sources"

export type SummaryInput = { region_id: string; sales_channel_id: string; window_days: number }

// Read only the facts needed for aggregates. Full product, lab, variant metadata and tile payloads are hydrated
// by the storefront for the bounded selected ids, never for the whole catalog.
// Three lean projections, read in parallel and merged by product id. One graph read joining categories, the strain
// profile and priced variants multiplied rows (categories x variants) and took seconds on the real catalog; the three
// separate reads return the same facts in a fraction of the time. The base read decides which products exist.
export const SUMMARY_READS = {
  base: ["id", "created_at", "metadata", "categories.handle"],
  strain: ["id", "strain_profile.brands", "strain_profile.effects", "strain_profile.effects_source"],
  variants: [
    "id", "variants.id", "variants.manage_inventory", "variants.allow_backorder",
    "variants.calculated_price.calculated_amount", "variants.calculated_price.original_amount",
  ],
}
export const SUMMARY_FIELDS = Array.from(new Set(Object.values(SUMMARY_READS).flat()))

export const readCatalogSummaryStep = createStep("read-catalog-summary", async (input: SummaryInput, { container }) => {
  const query = container.resolve<QueryLike>(ContainerRegistrationKeys.QUERY)
  const { data: regions } = await query.graph({ entity: "region", fields: ["id", "currency_code"], filters: { id: input.region_id } })
  const region = regions[0] as { currency_code: string } | undefined
  if (!region) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Region not found")
  // Resolve module links first, as the core store product route does. sales_channel_id is not a product property.
  const links = await readAllPages(async (skip, take) => {
    const { data } = await query.graph({
      entity: "product_sales_channel", fields: ["product_id"],
      filters: { sales_channel_id: [input.sales_channel_id] }, pagination: { skip, take, order: { product_id: "ASC" } },
    })
    return data as { product_id: string }[]
  }, 500)
  const ids = Array.from(new Set(links.map((link) => link.product_id)))
  const products: SummaryProduct[] = []
  const priceContext = { variants: { calculated_price: QueryContext({ region_id: input.region_id, currency_code: region.currency_code }) } }
  for (let at = 0; at < ids.length; at += 500) {
    const read = (fields: string[], context?: Record<string, unknown>) => query.graph({
      entity: "product",
      fields,
      filters: { status: "published", id: ids.slice(at, at + 500) },
      pagination: { take: 500, order: { id: "ASC" } },
      ...(context ? { context } : {}),
    }).then(({ data }) => data as SummaryProduct[])
    const [base, strain, priced] = await Promise.all([
      read(SUMMARY_READS.base), read(SUMMARY_READS.strain), read(SUMMARY_READS.variants, priceContext),
    ])
    const strainOf = new Map(strain.map((p) => [p.id, p.strain_profile ?? null]))
    const variantsOf = new Map(priced.map((p) => [p.id, p.variants ?? []]))
    for (const p of base) products.push({ ...p, strain_profile: strainOf.get(p.id) ?? null, variants: variantsOf.get(p.id) ?? [] })
  }
  // Per size, the best single stock location of the channel for every kit component (never summed across locations,
  // as Medusa reserves and as Deals reads it).
  const availability = await variantAvailability(query as never, products.flatMap((p) => (p.variants ?? []).map((v) => v.id)), input.sales_channel_id)
  return new StepResponse(summarizeCatalog(products, availability, Date.now(), input.window_days))
})

export const catalogSummaryWorkflow = createWorkflow(
  { name: "catalog-summary", store: false },
  (input: SummaryInput) => new WorkflowResponse(readCatalogSummaryStep(input))
)
