"use server"

import { sdk } from "@lib/config"
import { revalidateTag } from "next/cache"
import { getAuthHeaders, getCacheTag, getCartId, getHandedOverCart, removeHandedOverCart } from "./cookies"
import { getOrSetCart } from "./cart"
import { getCatalogMeta } from "./catalog"
import { leavePaidCart } from "./paid-cart"
import { messageOf } from "@lib/util/action-result"
import { dealProductDetails } from "@modules/deals/components/deal-product-details"
import { brandLabel } from "@modules/deals/components/presentation"

// Mix-and-match deals and the price rules, from the backend. Prices are always computed by the server
// (the bundle price, the crypto discount, the Cash App fee); nothing here prices anything.

export type PricingRules = {
  crypto_discount_percent: number | null
  cashapp_fee_percent: number | null
  first_order_free_shipping: { min_subtotal_cents: number } | null
  /** The rewards programme is on. Asking a cart for its store credit is a write (it can repair the cart), so checkout asks only then. */
  store_credit: boolean
}

const NO_RULES: PricingRules = { crypto_discount_percent: null, cashapp_fee_percent: null, first_order_free_shipping: null, store_credit: true }

/** Which price rules are on (display only). Never cached: the owner can switch a rule at any time. */
export async function getPricingRules(): Promise<PricingRules> {
  return sdk.client
    .fetch<{ rules: PricingRules }>("/store/deals-fees/rules", { method: "GET", cache: "no-store" })
    .then((r) => r.rules)
    .catch(() => NO_RULES)
}

export type DealVariationView = {
  index: number
  label: string
  unit_label: string
  total_units: number
  denomination_per_unit: number
  category_handle: string | null
  fixed_price_cents: number | null
}

export type DealView = {
  id: string
  title: string
  description: string | null
  category_handles: string[]
  default_variation_index: number
  max_per_strain: number
  sort_order: number
  variations: DealVariationView[]
}

export type BuilderProduct = {
  product_id: string
  handle: string
  title: string
  thumbnail: string | null
  brands: string[]
  category_handle: string
  variant_id: string
  unit_cents: number
  original_cents: number | null
  max_units: number
}

export type DealBuilderProduct = BuilderProduct & {
  details: ReturnType<typeof dealProductDetails>
}

type BuilderResponse = {
  deal: DealView
  variation_index: number
  products: DealBuilderProduct[]
  brandNames: Record<string, string>
  brands: { value: string; label: string }[]
}

export async function getDealBuilder(
  dealId: string,
  variationIndex: number
): Promise<BuilderResponse | null> {
  try {
    const [builder, brandNames] = await Promise.all([
      sdk.client.fetch<{ deal: DealView; variation_index: number; products: BuilderProduct[] }>(
        `/store/deals/${encodeURIComponent(dealId)}/products`,
        { method: "GET", query: { variation: variationIndex }, cache: "no-store" }
      ),
      getCatalogMeta().then((meta) => meta.brandNames).catch(() => ({})),
    ])
    const { deal, variation_index: index, products } = builder
    const unitLabel = deal.variations.find((variation) => variation.index === index)?.unit_label ?? ""
    const brands = Array.from(new Set(products.flatMap((product) => product.brands)), (value) => ({
      value,
      label: brandLabel(value, brandNames),
    })).sort((a, b) => a.label.localeCompare(b.label))
    return {
      ...builder,
      brandNames,
      brands,
      products: products.map((product) => ({
        ...product,
        details: dealProductDetails(product, unitLabel, brandNames),
      })),
    }
  } catch {
    return null
  }
}

export type BundleQuote =
  | { ok: true; complete: false; picked: number; total_units: number }
  | { ok: true; complete: true; picked: number; total_units: number; total_cents: number; list_cents: number; savings_cents: number }
  | { ok: false; message: string }

/** The server's price for a complete pick. */
export async function quoteBundle(input: {
  dealId: string
  variationIndex: number
  selections: Array<{ product_id: string; quantity: number }>
}): Promise<BundleQuote> {
  try {
    const r = await sdk.client.fetch<{
      complete: boolean
      picked: number
      total_units: number
      total_cents?: number
      list_cents?: number
      savings_cents?: number
    }>(`/store/deals/${encodeURIComponent(input.dealId)}/quote`, {
      method: "POST",
      body: { variation_index: input.variationIndex, selections: input.selections },
      cache: "no-store",
    })
    if (!r.complete) {
      return { ok: true, complete: false, picked: r.picked, total_units: r.total_units }
    }
    return {
      ok: true,
      complete: true,
      picked: r.picked,
      total_units: r.total_units,
      total_cents: r.total_cents ?? 0,
      list_cents: r.list_cents ?? 0,
      savings_cents: r.savings_cents ?? 0,
    }
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }
}

/** `notice`: what happened to the cart that was there before, to be told as well. */
export type BundleAddResult = ({ ok: true; total_cents: number; savings_cents: number; title: string } | { ok: false; message: string }) & { notice?: string }

type BundleInput = { countryCode: string; dealId: string; variationIndex: number; selections: Array<{ product_id: string; quantity: number }> }

/** Adds a whole bundle to the bag. Returns a result instead of throwing (Next hides thrown action messages in production). */
export async function addBundleToBag(input: BundleInput): Promise<BundleAddResult> {
  const result = await addBundle(input)
  const left = result.ok ? null : await leavePaidCart(input.countryCode)
  return left?.moved ? { ...(await addBundle(input)), notice: left.notice } : result
}

async function addBundle(input: BundleInput): Promise<BundleAddResult> {
  try {
    const cart = await getOrSetCart(input.countryCode)
    if (!cart) {
      return { ok: false, message: "Could not open your cart. Please try again." }
    }
    const headers = { ...(await getAuthHeaders()) }
    const r = await sdk.client.fetch<{ bundle: { total_cents: number; savings_cents: number; title: string } }>(
      `/store/carts/${cart.id}/bundles`,
      {
        method: "POST",
        body: { deal_id: input.dealId, variation_index: input.variationIndex, selections: input.selections },
        headers,
      }
    )
    // The backend adds a deal only when no payment of this cart is open at Main Store any more. Nothing of it is there now.
    if ((await getHandedOverCart())?.id === cart.id) await removeHandedOverCart()
    revalidateTag(await getCacheTag("carts"))
    return { ok: true, total_cents: r.bundle.total_cents, savings_cents: r.bundle.savings_cents, title: r.bundle.title }
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }
}

/** Removes every line of a bundle from the bag. */
export async function removeBundleFromBag(instanceId: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const cartId = await getCartId()
    if (!cartId) {
      return { ok: false, message: "Your cart is empty." }
    }
    const headers = { ...(await getAuthHeaders()) }
    await sdk.client.fetch(`/store/carts/${cartId}/bundles/${encodeURIComponent(instanceId)}`, { method: "DELETE", headers })
    revalidateTag(await getCacheTag("carts"))
    return { ok: true }
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }
}
