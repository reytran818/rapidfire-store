import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules, QueryContext } from "@medusajs/framework/utils"
import { isDeepStrictEqual } from "node:util"
import { summarizeCatalog, type SummaryProduct } from "../lib/catalog-summary/summary"
import { variantAvailability } from "../lib/deals/catalog"
import { SUMMARY_FIELDS, SUMMARY_READS } from "../workflows/catalog-summary"

/**
 * Read-only check that the catalog summary's three lean reads return the same facts as the single joined read they
 * replaced (audit review finding 4), on the database this runs against:
 *
 *   npx medusa exec ./src/scripts/check-catalog-summary-reads.ts
 *
 * Reads the default sales channel's published products both ways for the US region, compares every product (fields
 * sorted, arrays compared by id) and the summary built from each with one clock, and prints counts only. Writes nothing.
 * Exits non-zero on any difference.
 */
type Query = { graph: (args: Record<string, unknown>) => Promise<{ data: unknown[] }> }

const byId = <T extends { id?: string }>(rows: T[] | null | undefined) =>
  [...(rows ?? [])].sort((a, b) => String(a.id ?? JSON.stringify(a)).localeCompare(String(b.id ?? JSON.stringify(b))))

const normal = (p: SummaryProduct & { categories?: Array<{ handle?: string }> | null }) => ({
  id: p.id,
  created_at: p.created_at instanceof Date ? p.created_at.toISOString() : p.created_at ?? null,
  metadata: p.metadata ?? null,
  categories: [...(p.categories ?? [])].map((c) => c.handle).sort(),
  strain_profile: p.strain_profile
    ? { brands: p.strain_profile.brands ?? null, effects: p.strain_profile.effects ?? null, effects_source: p.strain_profile.effects_source ?? null }
    : null,
  variants: byId(p.variants).map((v) => ({
    id: v.id, manage_inventory: v.manage_inventory, allow_backorder: v.allow_backorder,
    calculated_amount: v.calculated_price?.calculated_amount ?? null, original_amount: v.calculated_price?.original_amount ?? null,
  })),
})

export default async function checkCatalogSummaryReads({ container }: ExecArgs) {
  const query = container.resolve<Query>(ContainerRegistrationKeys.QUERY)
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const [store] = await container.resolve(Modules.STORE).listStores({}, { take: 1 })
  const channel = store?.default_sales_channel_id
  const { data: regions } = await query.graph({ entity: "region", fields: ["id", "currency_code", "countries.iso_2"] })
  const region = (regions as Array<{ id: string; currency_code: string; countries?: { iso_2: string }[] }>)
    .find((r) => r.countries?.some((c) => c.iso_2 === "us"))
  if (!channel || !region) throw new Error("No default sales channel or US region")
  const { data: links } = await query.graph({ entity: "product_sales_channel", fields: ["product_id"], filters: { sales_channel_id: [channel] } })
  const ids = Array.from(new Set((links as { product_id: string }[]).map((l) => l.product_id)))
  const priceContext = { variants: { calculated_price: QueryContext({ region_id: region.id, currency_code: region.currency_code }) } }
  const read = async (fields: string[], at: number, context?: Record<string, unknown>) => (await query.graph({
    entity: "product", fields, filters: { status: "published", id: ids.slice(at, at + 500) },
    pagination: { take: 500, order: { id: "ASC" } }, ...(context ? { context } : {}),
  })).data as SummaryProduct[]
  const joined: SummaryProduct[] = []
  const merged: SummaryProduct[] = []
  for (let at = 0; at < ids.length; at += 500) {
    joined.push(...await read(SUMMARY_FIELDS, at, priceContext))
    const [base, strain, priced] = await Promise.all([
      read(SUMMARY_READS.base, at), read(SUMMARY_READS.strain, at), read(SUMMARY_READS.variants, at, priceContext),
    ])
    const strainOf = new Map(strain.map((p) => [p.id, p.strain_profile ?? null]))
    const variantsOf = new Map(priced.map((p) => [p.id, p.variants ?? []]))
    for (const p of base) merged.push({ ...p, strain_profile: strainOf.get(p.id) ?? null, variants: variantsOf.get(p.id) ?? [] })
  }
  const a = byId(joined).map(normal)
  const b = byId(merged).map(normal)
  const differing = a.filter((p, i) => !isDeepStrictEqual(p, b[i])).length + Math.abs(a.length - b.length)
  const variantIds = joined.flatMap((p) => (p.variants ?? []).map((v) => v.id))
  const availability = await variantAvailability(query as never, variantIds, channel)
  const now = Date.now()
  const summariesEqual = isDeepStrictEqual(summarizeCatalog(joined, availability, now, 30), summarizeCatalog(merged, availability, now, 30))
  logger.info(`[check-catalog-summary-reads] products joined=${a.length} merged=${b.length} differing=${differing} summary_equal=${summariesEqual}`)
  if (differing || !summariesEqual) process.exitCode = 1
}
