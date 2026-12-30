import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { DEALS_MODULE } from "../../modules/deals"
import type DealsModuleService from "../../modules/deals/service"
import { compareSizes, type ComparisonProduct } from "./compare-sizes"

type Rule = { attribute?: string | null }
type PriceRow = {
  id: string
  price_set?: {
    prices?: {
      min_quantity: number | null
      max_quantity: number | null
      price_rules?: Rule[] | null
      price_list?: { status?: string | null; price_list_rules?: Rule[] | null } | null
    }[]
  }
}

// The saving is computed from the anonymous public price (this page is one static copy for every shopper). Medusa
// prices a signed-in customer's cart with their own context, so a price or price list that depends on anything but
// the region (customer, customer group, any unknown attribute) can make the cart differ from what is shown here.
// Such a size is left out, so the line never promises a saving the cart does not give. A draft price list is not
// applied to any cart and is ignored.
const PUBLIC_ATTRIBUTES: ReadonlySet<string> = new Set(["region_id"])
const onlyPublicRules = (rules?: Rule[] | null) => (rules ?? []).every(r => PUBLIC_ATTRIBUTES.has(String(r.attribute)))

/** A size whose every price is unconditional on quantity and on who is asking. */
export function pricedForEveryone(row: PriceRow): boolean {
  const prices = row.price_set?.prices
  if (!prices?.length) return false
  return prices.every(p => {
    if (p.min_quantity !== null || p.max_quantity !== null) return false
    if (!onlyPublicRules(p.price_rules)) return false
    const list = p.price_list
    if (list && list.status !== "draft" && !onlyPublicRules(list.price_list_rules)) return false
    return true
  })
}

const reported = new Set<string>()
/** Forget what was reported (tests only). */
export const resetSizeComparisonReports = () => reported.clear()

function reportOnce(scope: MedusaContainer, error: unknown) {
  // The cause is the error's name and code, never its message (which can quote data).
  const e = error as { name?: string; code?: string; type?: string } | null
  const cause = [e?.name ?? "Error", e?.code ?? e?.type ?? ""].join(":")
  if (reported.has(cause)) return
  reported.add(cause)
  try {
    scope.resolve<{ warn: (m: string) => void }>(ContainerRegistrationKeys.LOGGER).warn(
      `[compare-sizes] price read failed (${cause}); the saving line is hidden. Logged once per process for this cause.`
    )
  } catch {
    // No logger: nothing more to do, the product page must still work.
  }
}

/** The one-pack price cannot establish a multi-pack total if any price has a quantity tier. */
export async function attachSizeComparisons(
  scope: MedusaContainer,
  product: ComparisonProduct & { size_comparisons?: Record<string, string> }
) {
  const variants = product.variants ?? []
  if (variants.length < 2 || !["oz", "g"].includes(String(product.metadata?.unit))) return
  try {
    const settings = await scope.resolve<DealsModuleService>(DEALS_MODULE).getSizeComparison()
    if (!settings.enabled) return
    const query = scope.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "product_variant",
      fields: [
        "id",
        "price_set.prices.min_quantity",
        "price_set.prices.max_quantity",
        "price_set.prices.price_rules.attribute",
        "price_set.prices.price_list.status",
        "price_set.prices.price_list.price_list_rules.attribute",
      ],
      filters: { id: variants.map(v => v.id) },
    })
    const eligible = new Set((data as PriceRow[]).filter(pricedForEveryone).map(row => row.id))
    const lines = compareSizes({ ...product, variants: variants.filter(v => eligible.has(v.id)) }, settings)
    if (Object.keys(lines).length) product.size_comparisons = lines
  } catch (error) {
    // A failed optional read must neither invent a saving nor take down the product.
    reportOnce(scope, error)
  }
}
