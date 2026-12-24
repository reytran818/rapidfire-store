import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { buildChecklist, type ChecklistItem } from "../../lib/ai/listing/checklist"
import { firstBrand, inSalesChannel, productRuleFacts, stockByVariant, type SizeStock } from "../../lib/catalog-health/rules"
import type { KnexLike } from "../../lib/inventory/ledger-store"
import { loadCatalogIndex } from "../../lib/inventory/restock/catalog-index"
import { dbOf, warehouseId } from "../../lib/inventory/settle"
import { strainService } from "../lab-data/coa-shared"
import { loadProducts } from "../lab-data/load-products"
import { warningsForRow } from "./review"
import { listingService, type GenerationRow } from "./shared"

// Read-only: the listing assistant's state for one product (the product-page
// widget). The latest generation saved to it, and for drafts the checklist
// of what staff must do before publishing. Every rule comes from
// lib/catalog-health/rules, the same one the catalog health report and the Lab data page use.

type Row = {
  id: string
  status: string
  description: string | null
  sales_channels?: Array<{ id: string }> | null
  thumbnail?: string | null
  images?: Array<{ url: string; metadata?: Record<string, unknown> | null }> | null
  variants?: Array<{
    id: string
    title: string
    manage_inventory?: boolean | null
    prices?: Array<{ amount: number | string; currency_code: string; price_list_id?: string | null }> | null
  }> | null
}

export async function productListingState(
  container: MedusaContainer,
  productId: string
): Promise<{ generation: GenerationRow | null; checklist: ChecklistItem[] | null; product_status: string | null }> {
  const service = listingService(container)
  const [generation] = (await service.listListingGenerations(
    { applied_product_id: productId },
    { order: { applied_at: "DESC" }, take: 1 }
  )) as unknown as GenerationRow[]
  // Lab state, categories and product type come from the loader the Lab data page uses.
  const [loaded] = await loadProducts(container, [productId])
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = (await query.graph({
    entity: "product",
    fields: [
      "id",
      "status",
      "description",
      "sales_channels.id",
      "thumbnail",
      "images.url",
      "images.metadata",
      "variants.id",
      "variants.title",
      "variants.manage_inventory",
      "variants.prices.amount",
      "variants.prices.currency_code",
      "variants.prices.price_list_id",
    ],
    filters: { id: productId },
  })) as unknown as { data: Row[] }
  const product = data[0]
  if (!loaded || !product) {
    return { generation: generation ?? null, checklist: null, product_status: null }
  }
  // The checklist is for every product that is not published yet: drafts the assistant made, drafts typed by hand,
  // imported or hidden ones. A published product gets one only if the assistant created it (its history stays visible).
  const wantsChecklist = generation?.applied_action === "created_draft" || product.status !== "published"
  // A certificate reading applied to this product (the certificate rule needs it: the numbers may have come from the reader).
  const coaApplied = wantsChecklist
    ? ((await strainService(container).listCoaExtractions(
        { status: "applied", applied_product_id: productId },
        { select: ["id"], take: 1 }
      )) as unknown as unknown[]).length > 0
    : false
  const warnings = generation ? warningsForRow(generation).filter((w) => w.severity === "warning") : []
  // Stock per size: the warehouse level minus reservations, in whole sellable units (the Low stock page's rule).
  const db = dbOf(container) as KnexLike
  const locationId = await warehouseId(db)
  const stock: Map<string, SizeStock> = locationId
    ? stockByVariant(await loadCatalogIndex(db, locationId, { productId }))
    : new Map()
  const facts = productRuleFacts({
    categories: loaded.categories,
    product_type: loaded.product_type,
    lab: { ...loaded.state, ...loaded.meta },
    appliedExtraction: coaApplied,
    variants: product.variants ?? [],
    stock,
  })
  const defaultChannel = wantsChecklist ? await defaultSalesChannelId(container) : null
  const checklist = wantsChecklist
    ? buildChecklist({
        status: product.status,
        description: product.description,
        thumbnail: product.thumbnail ?? null,
        images: (product.images ?? []).map((img) => ({ alt: typeof img.metadata?.alt === "string" ? img.metadata.alt : null })),
        coa_applied: coaApplied,
        brand: firstBrand(loaded.profile?.brands),
        category_count: loaded.category_ids.length,
        in_sales_channel: inSalesChannel((product.sales_channels ?? []).map((c) => c.id), defaultChannel),
        variants: facts.variants.map((v) => ({ title: v.title, usd_price: v.usd_price, stock: v.stock })),
        lab: { ...loaded.state, data_source: loaded.meta.data_source ?? null } as never,
        warnings: { count: warnings.length, reviewed: Boolean(generation?.warnings_reviewed_at) },
        lab_applicable: facts.lab_applicable,
      })
    : null
  return { generation: generation ?? null, checklist, product_status: product.status }
}

async function defaultSalesChannelId(container: MedusaContainer): Promise<string | null> {
  const { data } = (await container.resolve(ContainerRegistrationKeys.QUERY).graph({
    entity: "store",
    fields: ["default_sales_channel_id"],
    pagination: { take: 1 },
  })) as unknown as { data: Array<{ default_sales_channel_id?: string | null }> }
  return data[0]?.default_sales_channel_id ?? null
}
