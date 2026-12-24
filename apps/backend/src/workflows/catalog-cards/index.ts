import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { ContainerRegistrationKeys, MedusaError, QueryContext } from "@medusajs/framework/utils"
import { readAllPages } from "../../lib/catalog-health/paging"
import { getWholeLineAvailability } from "../../lib/catalog-summary/availability"
import { toCard, type CardProduct, type CardSource } from "../../lib/catalog-cards/cards"
import type { QueryLike } from "../../lib/recommendations/sources"

export type CardsInput = { region_id: string; sales_channel_id: string; category_id?: string; offset?: number; limit?: number }

// Four lean projections read in parallel and merged by product id, as the catalog summary does (DECISIONS.md "The
// catalog summary reads three lean projections in parallel"): one graph read joining categories, the strain profile
// and priced variants multiplies rows, and even the category join alone made the base read the slowest one. The base
// read decides which products exist (published, in the key's channel). A category listing first resolves the
// category's members with the store product route's rule (the category itself, active and not internal); the
// categories relation stays the product's whole relation, exactly as the store route returns it. Stock is read as soon as the
// variants are known. Variant metadata is read and cut to the public keys (`denomination`, `popular`) in toCard, so a
// card puts the popular bolt on the size staff flagged (else the first size), as the product page does.
export const CARD_READS = {
  base: ["id", "handle", "title", "thumbnail", "created_at", "metadata"],
  categories: ["id", "categories.id", "categories.handle", "categories.name"],
  strain: ["id", "strain_profile.*"],
  variants: [
    "id", "variants.id", "variants.title", "variants.manage_inventory", "variants.allow_backorder", "variants.metadata",
    "variants.calculated_price.calculated_amount", "variants.calculated_price.original_amount",
  ],
}

const CHUNK = 500

type Row = CardSource & { products?: { id: string }[] | null }

export const readCatalogCardsStep = createStep("read-catalog-cards", async (input: CardsInput, { container }) => {
  const query = container.resolve<QueryLike>(ContainerRegistrationKeys.QUERY)
  const { data: regions } = await query.graph({ entity: "region", fields: ["id", "currency_code"], filters: { id: input.region_id } })
  const region = regions[0] as { currency_code: string } | undefined
  if (!region) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Region not found")
  const categoryRule = input.category_id ? { id: [input.category_id], is_internal: false, is_active: true } : null
  // Membership through the module link, as the store product route resolves it (sales_channel_id is not a product column).
  const [links, members] = await Promise.all([
    readAllPages(async (skip, take) => {
      const { data } = await query.graph({
        entity: "product_sales_channel", fields: ["product_id"],
        filters: { sales_channel_id: [input.sales_channel_id] }, pagination: { skip, take, order: { product_id: "ASC" } },
      })
      return data as { product_id: string }[]
    }, CHUNK),
    categoryRule
      ? query.graph({ entity: "product_category", fields: ["id", "products.id"], filters: categoryRule })
        .then(({ data }) => new Set((data as Row[]).flatMap((c) => (c.products ?? []).map((p) => p.id))))
      : Promise.resolve(null),
  ])
  const candidates = Array.from(new Set(links.map((link) => link.product_id))).filter((id) => !members || members.has(id))
  // Paging runs over the PUBLISHED products of the listing (ids only, a cheap read), so `count` is the listing's size
  // and a page is never short because of drafts. The storefront reads the pages in parallel: several small reads stay
  // inside its per-read bound on a loaded backend where one large read would not.
  const published: string[] = []
  for (let at = 0; at < candidates.length; at += CHUNK) {
    const { data } = await query.graph({
      entity: "product", fields: ["id"],
      filters: { status: "published", id: candidates.slice(at, at + CHUNK) },
      pagination: { take: CHUNK, order: { id: "ASC" } },
    })
    published.push(...(data as { id: string }[]).map((p) => p.id))
  }
  published.sort()
  const offset = Math.max(0, input.offset ?? 0)
  const ids = published.slice(offset, offset + Math.min(CHUNK, Math.max(1, input.limit ?? CHUNK)))
  // The anonymous store pricing context (region and its currency): what /store/products prices without a customer.
  const priceContext = { variants: { calculated_price: QueryContext({ region_id: input.region_id, currency_code: region.currency_code }) } }
  const products: CardSource[] = []
  const availability: Record<string, number | null> = {}
  for (let at = 0; at < ids.length; at += CHUNK) {
    const chunk = ids.slice(at, at + CHUNK)
    const read = (fields: string[], filters: Record<string, unknown> = {}, context?: Record<string, unknown>) => query.graph({
      entity: "product",
      fields,
      filters: { status: "published", id: chunk, ...filters },
      pagination: { take: CHUNK, order: { id: "ASC" } },
      ...(context ? { context } : {}),
    }).then(({ data }) => data as Row[])
    const priced = read(CARD_READS.variants, {}, priceContext)
    const [base, categories, strain, variants] = await Promise.all([
      read(CARD_READS.base),
      // Every category of the product, as GET /store/products returns the relation even for a category listing (checked
      // against the real modules by integration-tests/http/catalog-cards.spec.ts; a `categories` filter on this read
      // would not trim the relation either).
      read(CARD_READS.categories),
      read(CARD_READS.strain),
      priced.then(async (rows) => {
        const managed = rows.flatMap((p) => (p.variants ?? []).filter((v) => v.manage_inventory).map((v) => v.id))
        const stock = await getWholeLineAvailability(query as never, { variant_ids: managed, sales_channel_id: input.sales_channel_id })
        for (const [id, v] of Object.entries(stock)) availability[id] = v.availability
        return rows
      }),
    ])
    const categoriesOf = new Map(categories.map((p) => [p.id, p.categories ?? []]))
    const strainOf = new Map(strain.map((p) => [p.id, p.strain_profile ?? null]))
    const variantsOf = new Map(variants.map((p) => [p.id, p.variants ?? []]))
    for (const p of base) {
      products.push({ ...p, categories: categoriesOf.get(p.id) ?? [], strain_profile: strainOf.get(p.id) ?? null, variants: variantsOf.get(p.id) ?? [] })
    }
  }
  const cards: CardProduct[] = products.map((p) => toCard(p, availability))
  return new StepResponse({ products: cards, count: published.length, offset })
})

export const catalogCardsWorkflow = createWorkflow(
  { name: "catalog-cards", store: false },
  (input: CardsInput) => new WorkflowResponse(readCatalogCardsStep(input))
)
