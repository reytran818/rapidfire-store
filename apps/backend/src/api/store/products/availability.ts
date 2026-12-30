import { attachSizeComparisons } from "../../../lib/pricing-rules/size-comparison-read"
import type { MedusaStoreRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { prepareInventoryQuantityFields } from "@medusajs/medusa/api/utils/middlewares/products/variant-inventory-quantity"
import { transformAndValidateSalesChannelIds } from "@medusajs/medusa/api/utils/middlewares/products/filter-by-valid-sales-channels"
import { getWholeLineAvailability } from "../../../lib/catalog-summary/availability"

type Variant = { id: string; manage_inventory?: boolean; inventory_quantity?: number | null }
type Product = { variants?: Variant[] }
type Body = { product?: Product; products?: Product[]; variant?: Variant; variants?: Variant[] }
type Handler = (req: MedusaStoreRequest, res: MedusaResponse) => Promise<unknown>

/** Keep the installed product handlers, tax prices and projections; replace only requested stock hydration. */
export async function respondWithWholeLineStock(req: MedusaStoreRequest, res: MedusaResponse, handler: Handler, variantResponse = false) {
  const { fields, withInventoryQuantity } = prepareInventoryQuantityFields(req.queryConfig.fields, { relation: variantResponse ? undefined : "variants" })
  if (!withInventoryQuantity) return handler(req, res)
  const channels = transformAndValidateSalesChannelIds(req)
  if (channels.length !== 1) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Inventory availability requires a single publishable-key sales channel")
  }
  req.queryConfig.fields = fields
  let body: Body | undefined
  // Capture before serialization so no pooled quantity is sent, including on an inventory read failure.
  const capture = new Proxy(res, { get(target, key) {
    if (key === "json") return (value: Body) => { body = value; return target }
    return Reflect.get(target, key)
  } })
  await handler(req, capture)
  if (!body) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Product response unavailable")
  const variants = variantResponse
    ? body.variants ?? (body.variant ? [body.variant] : [])
    : (body.products ?? (body.product ? [body.product] : [])).flatMap(p => p.variants ?? [])
  const availability = await getWholeLineAvailability(req.scope.resolve(ContainerRegistrationKeys.QUERY), {
    variant_ids: variants.filter(v => v.manage_inventory).map(v => v.id), sales_channel_id: channels[0],
  })
  for (const variant of variants) {
    if (variant.manage_inventory) variant.inventory_quantity = availability[variant.id]?.availability ?? null
  }
  // Only detail reads by handle (page and sheet), after channel stock and calculated prices agree.
  if (req.query?.handle && body.products?.length === 1) {
    await attachSizeComparisons(req.scope, body.products[0])
  }
  return res.json(body)
}
