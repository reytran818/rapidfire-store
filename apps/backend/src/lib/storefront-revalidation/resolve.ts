import type { CatalogEvent } from "./batch"
import { splitBrands } from "./brand-slug"

type Ref = { id: string; handle?: string }
type Category = Ref & { parent_category?: Category | null }
type Product = Ref & { categories?: Category[]; strain_profile?: { brands?: string[] } | null }
export type GraphRow = Product & { product_id?: string; price_set_id?: string; inventory_item_id?: string; variant?: { product_id?: string } | { product_id?: string }[] }
export type GraphQuery = {
  graph(input: { entity: string; fields: string[]; filters: Record<string, unknown> }): Promise<{ data: GraphRow[] }>
}
export type CatalogChange = { products: Ref[]; categories: Ref[]; brands: string[]; all: boolean; categoryMetadata: boolean; shopSettings?: string[] }
const SHOP_SETTINGS_EVENT = "shop-settings.updated"
const unique = (values: (string | undefined)[]) => Array.from(new Set(values.filter((v): v is string => !!v)))

/** Reads only catalog identifiers through Medusa graph, including cross-module links. */
export async function resolveChange(query: GraphQuery, events: CatalogEvent[]): Promise<CatalogChange> {
  const productIds = new Set<string>()
  let all = false
  let categoryMetadata = false
  const grouped = new Map<string, string[]>()
  // Shop settings (contact details, the New window, dashboard blocks, order minimum): the id IS the kind. It never sweeps the catalog.
  const shopSettings = unique(events.filter((e) => e.name === SHOP_SETTINGS_EVENT).map((e) => e.id))
  for (const event of events) {
    if (event.name === SHOP_SETTINGS_EVENT) continue
    const entity = event.name.split(".").slice(-2, -1)[0]
    grouped.set(entity, unique([...(grouped.get(entity) ?? []), event.id]))
    // Before-images aren't emitted: a rename, membership edit or deletion can
    // leave an old category/brand/handle cached. Only these cases need a sweep.
    if (entity === "product" || entity === "product-category") all = true
    if (entity === "product-category") categoryMetadata = true
  }
  const read = async (entity: string, fields: string[], filters: Record<string, unknown>) => (await query.graph({ entity, fields, filters })).data
  for (const [entity, ids] of grouped) {
    let found: (string | undefined)[] = []
    switch (entity) {
      case "product": found = ids; break
      case "LinkProductSalesChannel": {
        all = true
        const links = await read("product_sales_channel", ["product_id"], { id: ids })
        found = links.map((row) => row.product_id)
        break
      }
      case "strain-profile": {
        // Lab and brand edits have no before-image. Sweep old brand membership too.
        all = true
        const links = await read("product_strain_profile", ["product_id"], { strain_profile_id: ids })
        found = links.map((row) => row.product_id)
        break
      }
      case "product-variant": {
        const rows = await read("product_variant", ["id", "product_id"], { id: ids })
        if (rows.length < ids.length) all = true
        found = rows.map((row) => row.product_id)
        break
      }
      case "price":
      case "price-list":
      case "price-set": {
        let sets = ids
        if (entity !== "price-set") {
          const rows = await read("price", ["id", "price_set_id"], entity === "price-list" ? { price_list_id: ids } : { id: ids })
          if (!rows.length || (entity === "price" && rows.length < ids.length)) all = true
          sets = unique(rows.map((row) => row.price_set_id))
        }
        const links = sets.length ? await read("product_variant_price_set", ["variant.product_id"], { price_set_id: sets }) : []
        if (!links.length) all = true
        found = links.flatMap((row) => (Array.isArray(row.variant) ? row.variant : [row.variant]).map((variant) => variant?.product_id))
        if (!unique(found).length) all = true
        break
      }
      case "inventory-level":
      case "reservation-item":
      case "inventory-item": {
        let items = ids
        if (entity !== "inventory-item") {
          const rows = await read(entity === "inventory-level" ? "inventory_level" : "reservation", ["id", "inventory_item_id"], { id: ids })
          if (rows.length < ids.length) all = true
          items = unique(rows.map((row) => row.inventory_item_id))
        }
        const links = items.length ? await read("product_variant_inventory_item", ["variant.product_id"], { inventory_item_id: items }) : []
        if (!links.length) all = true
        found = links.flatMap((row) => (Array.isArray(row.variant) ? row.variant : [row.variant]).map((variant) => variant?.product_id))
        if (!unique(found).length) all = true
        break
      }
      default: all = true // category, promotion and rule edits may affect any product
    }
    for (const id of unique(found)) productIds.add(id)
  }
  const products = productIds.size ? await read("product", ["id", "handle", "categories.id", "categories.handle", "categories.parent_category.id", "categories.parent_category.handle", "strain_profile.brands"], { id: Array.from(productIds) }) : []
  if (products.length < productIds.size) all = true
  const categories = new Map<string, Ref>()
  const brands = new Set<string>()
  for (const product of products) {
    for (const category of product.categories ?? []) {
      for (let current: Category | null | undefined = category; current; current = current.parent_category) categories.set(current.id, { id: current.id, handle: current.handle })
    }
    const { slugs, dropped } = splitBrands(product.strain_profile?.brands)
    for (const slug of slugs) brands.add(slug)
    if (dropped.length) console.warn(`[storefront-revalidation] product ${product.id} has a brand with no valid page slug (${dropped.length}); fix it in the lab data page`)
  }
  if (products.length > 50 || categories.size > 50 || brands.size > 50) all = true
  return {
    products: products.slice(0, 50).map(({ id, handle }) => ({ id, handle })),
    categories: Array.from(categories.values()).slice(0, 50),
    brands: Array.from(brands).slice(0, 50),
    all,
    categoryMetadata,
    // Present only when a shop setting changed, so older readers and every catalog-only change keep their exact shape.
    ...(shopSettings.length ? { shopSettings } : {}),
  } as CatalogChange
}
