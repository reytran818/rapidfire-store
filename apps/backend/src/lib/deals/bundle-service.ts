import { randomBytes } from "crypto"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError, Modules } from "@medusajs/framework/utils"
import { addToCartWorkflow, deleteLineItemsWorkflow } from "@medusajs/medusa/core-flows"
import { DEALS_MODULE } from "../../modules/deals"
import type DealsModuleService from "../../modules/deals/service"
import { centsToAmount } from "../pricing-rules/money"
import { loadDealsFeesSettings } from "../pricing-rules/settings-store"
import { StoreContext, loadCatalogForCategories, loadStoreContext } from "./catalog"
import { DealConfig, DealVariation, MAX_BUNDLES_PER_CART, bundleAmount, dealVersion, variationLabel } from "./config"
import { assessFixedPrice } from "./fixed-price"
import {
  CatalogProduct,
  bundleSizeVariant,
  eligibleForVariation,
  maxUnitsPerStrain,
} from "./eligibility"
import { BundleLine, BundleUnit, PricedProduct, allocateBundleLines, priceBundle } from "./pricing"
import { signBundleLine } from "./sign"

export type BundleSelection = { product_id: string; quantity: number }

export { MAX_BUNDLES_PER_CART }

function fail(message: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message, "shopper_refusal")
}

export async function loadDeal(container: Pick<MedusaContainer, "resolve">, id: string, opts: { activeOnly?: boolean } = {}): Promise<DealConfig> {
  const service = container.resolve(DEALS_MODULE) as DealsModuleService
  const [deal] = await service.listDeals({ id }, { take: 1 })
  if (!deal || (opts.activeOnly !== false && deal.status !== "active")) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "This deal is not available")
  }
  return deal as unknown as DealConfig
}

export async function loadActiveDeals(container: Pick<MedusaContainer, "resolve">): Promise<DealConfig[]> {
  const service = container.resolve(DEALS_MODULE) as DealsModuleService
  const deals = await service.listDeals({ status: "active" }, { order: { sort_order: "ASC" }, take: 100 })
  return deals as unknown as DealConfig[]
}

export type BuilderProduct = {
  product_id: string
  handle: string
  title: string
  thumbnail: string | null
  brands: string[]
  category_handle: string
  variant_id: string
  /** Price of one unit in cents (sale-aware) and the regular price when on sale. */
  unit_cents: number
  original_cents: number | null
  /** Most units of this strain the bundle may hold right now. */
  max_units: number
}

/** Everything the builder shows for one variation: products that fit it, in stock, with prices. */
export async function listBuilderProducts(
  container: Pick<MedusaContainer, "resolve">,
  deal: DealConfig,
  variationIndex: number,
  ctx: StoreContext
): Promise<BuilderProduct[]> {
  const variation = variationOf(deal, variationIndex)
  const handles = variation.category_handle ? [variation.category_handle] : deal.category_handles
  const catalog = await loadCatalogForCategories(container, handles, ctx)
  return eligibleForVariation(deal, variation, catalog)
    .map(({ product, size, category_handle }) => ({
      product_id: product.id,
      handle: product.handle,
      title: product.title,
      thumbnail: product.thumbnail ?? null,
      brands: product.brands ?? [],
      category_handle,
      variant_id: size.id,
      unit_cents: size.price_cents as number,
      original_cents: size.original_cents ?? null,
      max_units: maxUnitsPerStrain(deal, variation, size),
    }))
    .filter((p) => p.max_units > 0)
    .sort((a, b) => a.title.localeCompare(b.title))
}

export function variationOf(deal: DealConfig, index: number): DealVariation {
  const variation = deal.variations[index]
  if (!variation) {
    fail("Choose a bundle size")
  }
  return variation
}

export type PreparedBundle = {
  deal: DealConfig
  variation_index: number
  variation: DealVariation
  total_cents: number
  list_cents: number
  savings_cents: number
  lines: BundleLine[]
  units: BundleUnit[]
  category_handle: string
}

/** Validates a pick against the deal and prices it. Throws a shopper-readable error when it does not fit. */
export async function prepareBundle(
  container: Pick<MedusaContainer, "resolve">,
  input: { deal: DealConfig; variationIndex: number; selections: BundleSelection[]; ctx: StoreContext }
): Promise<PreparedBundle> {
  const { deal, ctx } = input
  const variation = variationOf(deal, input.variationIndex)
  const perProduct = new Map<string, number>()
  for (const s of input.selections) {
    const q = Number(s.quantity)
    if (!s.product_id || !Number.isInteger(q) || q < 1) {
      fail("Each pick needs a product and a whole quantity")
    }
    perProduct.set(s.product_id, (perProduct.get(s.product_id) ?? 0) + q)
  }
  const picked = Array.from(perProduct.values()).reduce((a, b) => a + b, 0)
  if (picked !== variation.total_units) {
    fail(`Pick exactly ${variation.total_units} to complete this deal (you picked ${picked})`)
  }

  const handles = variation.category_handle ? [variation.category_handle] : deal.category_handles
  const catalog = await loadCatalogForCategories(container, handles, ctx)
  const eligible = new Map(eligibleForVariation(deal, variation, catalog).map((e) => [e.product.id, e]))

  const units: BundleUnit[] = []
  const priced: PricedProduct[] = []
  const categories = new Set<string>()
  for (const [productId, quantity] of perProduct) {
    const entry = eligible.get(productId)
    if (!entry) {
      fail("One of your picks is not available for this deal right now")
    }
    const max = maxUnitsPerStrain(deal, variation, entry.size)
    if (quantity > max) {
      fail(`You can add at most ${max} of "${entry.product.title}" to this deal`)
    }
    categories.add(entry.category_handle)
    const bundleVariant = bundleSizeVariant(entry.product as CatalogProduct, variation, entry.size)
    priced.push({
      product_id: productId,
      unit_price_cents: entry.size.price_cents as number,
      bundle_size_price_cents: bundleVariant?.price_cents ?? null,
    })
    for (let i = 0; i < quantity; i++) {
      units.push({ variant_id: entry.size.id, product_id: productId, list_cents: entry.size.price_cents as number })
    }
  }
  if (categories.size > 1) {
    fail("This deal is limited to one product category. Pick everything from the same one.")
  }
  // list_cents is what one unit costs today (sale-aware): what the shopper would pay buying them one by one.
  const price = priceBundle(priced, units, variation)
  // A fixed price must be above $0 and below what these exact units cost one by one; a big saving only warns staff.
  const settings = await loadDealsFeesSettings(container)
  const findings = assessFixedPrice({
    fixed_cents: variation.fixed_price_cents,
    regular_total_cents: price.list_cents,
    max_saving_percent: settings.deal_max_saving_percent,
  })
  if (findings.length) {
    const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as { warn(m: string): void }
    for (const finding of findings) {
      logger.warn(`[deals-fees] deal ${deal.id} ${finding.severity}: ${finding.message}`)
    }
    // Only a price of $0 or less refuses. A fixed price at or above THESE units' regular total is not an error of the
    // shopper's: priceBundle charges the units' own total, so the pick stays buyable.
    if (findings.some((f) => f.severity === "block" && f.code === "fixed_price_zero")) {
      fail("This deal cannot be priced right now. Please choose different items or another deal.")
    }
  }
  const lines = allocateBundleLines(price.total_cents, units)
  return {
    deal,
    variation_index: input.variationIndex,
    variation,
    total_cents: price.total_cents,
    list_cents: price.list_cents,
    savings_cents: price.savings_cents,
    lines,
    units,
    category_handle: Array.from(categories)[0],
  }
}

type CartItemRow = { id: string; metadata?: Record<string, unknown> | null }

async function cartBundleItems(container: Pick<MedusaContainer, "resolve">, cartId: string) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as {
    graph(args: Record<string, unknown>): Promise<{ data: Array<{ id: string; completed_at?: unknown; items?: CartItemRow[] }> }>
  }
  const { data } = await query.graph({ entity: "cart", fields: ["id", "completed_at", "items.id", "items.metadata"], filters: { id: cartId } })
  const cart = data[0]
  if (!cart) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Cart not found")
  }
  if (cart.completed_at) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This cart is already completed", "shopper_refusal")
  }
  const byInstance = new Map<string, string[]>()
  for (const item of cart.items ?? []) {
    const id = (item.metadata?.bundle as { instance_id?: string } | undefined)?.instance_id
    if (id) {
      byInstance.set(id, [...(byInstance.get(id) ?? []), item.id])
    }
  }
  return byInstance
}

/**
 * Adds a whole bundle to a cart: re-validated, priced and signed by the server; stock is checked by Medusa. `beforeAdding` runs once the
 * pick is found good, and stops it by throwing.
 */
export async function addBundleToCart(
  container: MedusaContainer,
  input: { cartId: string; dealId: string; variationIndex: number; selections: BundleSelection[]; salesChannelId?: string | null; regionId?: string | null },
  beforeAdding: () => Promise<void> = async () => undefined
): Promise<{ instance_id: string; total_cents: number; list_cents: number; savings_cents: number; title: string }> {
  // Two adds at once must not both pass the bag limit: serialised per cart under a key of its own (addToCartWorkflow
  // takes the cart lock itself, so that one cannot be held here).
  const locking = container.resolve(Modules.LOCKING) as { execute: <T>(keys: string, job: () => Promise<T>, args?: { timeout?: number }) => Promise<T> }
  return locking.execute(`bundle-add:${input.cartId}`, () => addBundleLocked(container, input, beforeAdding), { timeout: 10 })
}

async function addBundleLocked(
  container: MedusaContainer,
  input: { cartId: string; dealId: string; variationIndex: number; selections: BundleSelection[]; salesChannelId?: string | null; regionId?: string | null },
  beforeAdding: () => Promise<void>
): Promise<{ instance_id: string; total_cents: number; list_cents: number; savings_cents: number; title: string }> {
  const deal = await loadDeal(container, input.dealId)
  const existing = await cartBundleItems(container, input.cartId)
  if (existing.size >= MAX_BUNDLES_PER_CART) {
    fail(`A cart can hold at most ${MAX_BUNDLES_PER_CART} deal bundles`)
  }
  const ctx = await loadStoreContext(container, { salesChannelId: input.salesChannelId, regionId: input.regionId })
  const prepared = await prepareBundle(container, { deal, variationIndex: input.variationIndex, selections: input.selections, ctx })
  const instanceId = `bdl_${randomBytes(6).toString("hex")}`
  const units = prepared.units.length
  const version = dealVersion(deal)

  const items = prepared.lines.map((line) => {
    const claim = {
      cart_id: input.cartId,
      instance_id: instanceId,
      deal_id: deal.id,
      variation_index: prepared.variation_index,
      variant_id: line.variant_id,
      quantity: line.quantity,
      unit_cents: line.unit_cents,
      bundle_units: units,
      bundle_total_cents: prepared.total_cents,
      deal_version: version,
    }
    return {
      variant_id: line.variant_id,
      quantity: line.quantity,
      unit_price: centsToAmount(line.unit_cents),
      compare_at_unit_price: line.list_cents > line.unit_cents ? centsToAmount(line.list_cents) : undefined,
      metadata: {
        bundle: {
          instance_id: instanceId,
          deal_id: deal.id,
          deal_title: deal.title,
          variation_index: prepared.variation_index,
          variation_label: variationLabel(prepared.variation),
          bundle_units: units,
          bundle_total_cents: prepared.total_cents,
          deal_version: version,
          list_unit_cents: line.list_cents,
          sig: signBundleLine(claim),
        },
      },
    }
  })
  await beforeAdding()
  await addToCartWorkflow(container).run({ input: { cart_id: input.cartId, items } })
  return {
    instance_id: instanceId,
    total_cents: prepared.total_cents,
    list_cents: prepared.list_cents,
    savings_cents: prepared.savings_cents,
    title: deal.title,
  }
}

/** Removes every line of a bundle (a bundle is never partly removed). */
export async function removeBundleFromCart(container: MedusaContainer, cartId: string, instanceId: string): Promise<number> {
  const byInstance = await cartBundleItems(container, cartId)
  const ids = byInstance.get(instanceId)
  if (!ids?.length) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "That bundle is not in your cart")
  }
  await deleteLineItemsWorkflow(container).run({ input: { cart_id: cartId, ids } })
  return ids.length
}

export { bundleAmount }
