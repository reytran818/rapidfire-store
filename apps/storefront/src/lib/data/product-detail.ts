"use server"

import { listProducts } from "@lib/data/products"
import { getRegion } from "@lib/data/regions"
import { DetailProduct, toDetailProduct } from "@lib/util/product-detail"
import { ProductWithStrain } from "@lib/util/strain"
import { getCatalogMeta } from "./catalog"

/** listProducts defaults plus the strain profile and categories the detail view needs. */
const PRODUCT_FIELDS =
  "id,handle,title,subtitle,description,thumbnail,variants.id,variants.title,variants.manage_inventory,variants.allow_backorder,*variants.calculated_price,+variants.inventory_quantity,*variants.images,*variants.options,*variants,+metadata,+tags,*images,*strain_profile,*categories"

/**
 * Loads one product for the modal (?product=<handle>). Returns null when not found.
 * Read for the product route handler, which catches (action-throws-ok below).
 * Always the anonymous price context: /api/product-detail answers it with a
 * public, shared cache header, so it must never carry customer-specific prices.
 */
// action-throws-ok: read for the product-detail route handler, which catches
export async function getProductDetail(
  handle: string,
  countryCode: string
): Promise<DetailProduct | null> {
  if (!handle || !/^[a-z0-9-]+$/i.test(handle)) return null
  const region = await getRegion(countryCode)
  if (!region) return null

  const [product, meta] = await Promise.all([
    listProducts({
      countryCode,
      queryParams: { handle, fields: PRODUCT_FIELDS },
      anonymous: true,
    }).then(({ response }) => response.products[0]),
    getCatalogMeta(),
  ])
  if (!product) return null

  return toDetailProduct(
    product as ProductWithStrain,
    meta.brandNames,
    region.currency_code
  )
}
