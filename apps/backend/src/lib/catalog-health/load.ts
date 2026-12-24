import type { MedusaContainer, PriceDTO } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { appliedCoaProductIds } from "../../api/admin/lab-data/helpers"
import { loadProducts } from "../../workflows/lab-data/load-products"
import { computeCompleteness } from "../lab-data/completeness"
import { loadCatalogIndex } from "../inventory/restock/catalog-index"
import { dbOf, warehouseId } from "../inventory/settle"
import type { KnexLike } from "../inventory/ledger-store"
import { readAllPages } from "./paging"
import type { HealthProduct } from "./evaluate"
import { firstBrand, inSalesChannel, productRuleFacts, stockByVariant, type SizeStock, type PriceRaw } from "./rules"

// Reads everything the health report needs with the existing readers (the lab-data loader and the catalog index):
// no new SQL.

const altOf = (metadata: Record<string, unknown> | null | undefined): string | null =>
  typeof metadata?.alt === "string" && metadata.alt.trim() ? metadata.alt.trim() : null

export async function loadHealthProducts(container: MedusaContainer): Promise<HealthProduct[]> {
  const productsPromise = loadProducts(container, undefined, { inventory: false, commerce: true })
  const pricesPromise = (async () => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    // Read scalar link IDs, without hydrating price-set entities or waiting for the product graph.
    // Catalog health covers the whole catalog; other link rows cannot enter the result without a loaded variant.
    const links = await readAllPages(async (skip, take) => {
      const { data } = await query.graph({
        entity: "product_variant_price_set", fields: ["variant_id", "price_set_id"],
        pagination: { skip, take, order: { id: "ASC" } },
      })
      return data as Array<{ variant_id: string; price_set_id: string }>
    })
    const ids = [...new Set(links.map((link) => link.price_set_id))]
    // The health rule needs base USD prices. Sale-list graphs connect otherwise unrelated price sets
    // in the ORM serializer, so read scalar base-price rows in one module-service batch.
    const prices = ids.length ? await container.resolve(Modules.PRICING).listPrices(
      // No price_list_id filter: a null filter is not guaranteed to be honoured by the pricing repository, so
      // base prices are told apart from sale or override list prices in code, from the selected column.
      { price_set_id: ids, currency_code: "usd" },
      { select: ["price_set_id", "amount", "currency_code", "price_list_id", "rules_count", "min_quantity", "max_quantity"], take: null }
    ) as Array<PriceDTO & { price_list_id?: string | null; rules_count?: number | null }> : []
    const bySet = new Map<string, PriceRaw[]>()
    for (const price of prices) {
      // Only an explicit null is a base price. A row whose price_list_id came back absent (undefined) is unknown, so
      // it never counts as a base price (a sale price must not stand in for it).
      if (!price.price_set_id || price.price_list_id !== null) continue
      const rows = bySet.get(price.price_set_id) ?? []
      rows.push({
        amount: Number(price.amount), currency_code: price.currency_code ?? "", price_list_id: null,
        rules_count: price.rules_count ?? null, min_quantity: price.min_quantity ?? null, max_quantity: price.max_quantity ?? null,
      })
      bySet.set(price.price_set_id, rows)
    }
    return new Map(links.map((link) => [link.variant_id, bySet.get(link.price_set_id) ?? []]))
  })()
  const stockPromise = (async () => {
    const db = dbOf(container) as KnexLike
    const locationId = await warehouseId(db)
    // One warehouse index, independent of the number of products. No inventory graph in the lab summary.
    return locationId ? stockByVariant(await loadCatalogIndex(db, locationId)) : new Map<string, SizeStock>()
  })()
  const defaultChannelPromise = (async () => {
    const { data } = (await container.resolve(ContainerRegistrationKeys.QUERY).graph({
      entity: "store", fields: ["default_sales_channel_id"], pagination: { take: 1 },
    })) as unknown as { data: Array<{ default_sales_channel_id?: string | null }> }
    return data[0]?.default_sales_channel_id ?? null
  })()
  const [products, prices, applied, stock, defaultChannel] = await Promise.all([
    productsPromise,
    pricesPromise,
    productsPromise.then((products) => appliedCoaProductIds(container, products.map((p) => p.id))),
    stockPromise,
    defaultChannelPromise,
  ])

  return products.map((p) => {
    const extra = p.commerce
    const facts = productRuleFacts({
      categories: p.categories,
      product_type: p.product_type,
      lab: { ...p.state, ...p.meta },
      appliedExtraction: applied.has(p.id),
      variants: (extra?.variants ?? []).map((variant) => ({ ...variant, prices: prices.get(variant.id) ?? [] })),
      stock,
    })
    const completeness = computeCompleteness({ ...p.state, ...p.meta }, facts.kind, { coaBacked: facts.coa_backed })
    return {
      id: p.id,
      handle: p.handle,
      title: p.title,
      status: p.status,
      thumbnail: p.thumbnail,
      images: (extra?.images ?? []).map((img) => ({ url: img.url, alt: altOf(img.metadata) })),
      brand: firstBrand(p.profile?.brands),
      has_description: Boolean(extra?.description?.trim()),
      in_sales_channel: inSalesChannel(extra?.sales_channel_ids, defaultChannel),
      category_count: p.category_ids.length,
      variants: facts.variants,
      lab_applicable: facts.lab_applicable,
      coa_backed: facts.coa_backed,
      effects_ai_suggested: completeness.effects_ai_suggested,
    }
  })
}
