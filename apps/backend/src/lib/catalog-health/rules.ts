import { purchasableUnits } from "../inventory/low-stock/evaluate"
import type { CatalogIndex } from "../inventory/restock/types"
import { isCoaBacked } from "../lab-data/agent-signals"
import { isPlaceholderZero, POTENCY_NUMBER_FIELDS } from "../lab-data/completeness"
import { detectProductKind } from "../lab-data/product-kind"
import type { KindInfo } from "../lab-data/types"

// One rule per question. The publish checklist, the catalog health report, the Lab data page (serialised signals and
// the completeness filter) and the Low stock page all call these, so they cannot disagree about the same product.
// Pure: no Medusa, no database. Tested in __tests__/rules.unit.spec.ts and __tests__/surfaces.unit.spec.ts.

/**
 * How one size stands at the warehouse. `short` = the shared pool still holds some stock but fewer units than this
 * size draws (a 20 g pool and a 1 oz size): the size cannot be sold, yet the product is not out of stock.
 */
export type SizeStock = "ok" | "short" | "none" | "no_level" | "not_managed"

/**
 * Per variant: the worst state over the inventory items that feed it. A variant that manages inventory and feeds no
 * item at all is `no_level`. A stock level of null means the item has no level at the warehouse (unknown, not zero).
 * The size is judged in whole sellable units, the same way the Low stock page judges it (purchasableUnits).
 */
export function stockByVariant(index: CatalogIndex): Map<string, SizeStock> {
  const rank: Record<SizeStock, number> = { ok: 0, not_managed: 0, short: 1, none: 2, no_level: 3 }
  const out = new Map<string, SizeStock>()
  for (const item of index.items) {
    for (const v of item.variants) {
      let state: SizeStock
      if (v.manage_inventory === false) state = "not_managed"
      else if (item.stocked === null) state = "no_level"
      else {
        const available = item.stocked - (item.reserved ?? 0)
        state = purchasableUnits(available, v.required_quantity) > 0 ? "ok" : available > 0 ? "short" : "none"
      }
      const before = out.get(v.variant_id)
      if (!before || rank[state] > rank[before]) out.set(v.variant_id, state)
    }
  }
  return out
}

/** A variant's stock state, honouring the variant's own manage_inventory flag. */
export function variantStock(variant: { id: string; manage_inventory?: boolean | null }, stock: ReadonlyMap<string, SizeStock>): SizeStock {
  if (variant.manage_inventory === false) return "not_managed"
  return stock.get(variant.id) ?? "no_level"
}

/**
 * A size counts as stocked when the warehouse can sell it now. A size Medusa does not track has nothing to enter
 * (its stock is never counted), so it is not reported as missing.
 */
export function sizeIsStocked(stock: SizeStock): boolean {
  return stock === "ok" || stock === "not_managed"
}

/** The first non-empty brand slug on a strain profile's `brands` list. */
export function firstBrand(brands: unknown): string | null {
  return Array.isArray(brands) ? (brands.find((b): b is string => typeof b === "string" && b.trim() !== "") ?? null) : null
}

/**
 * Whether a product can be seen by the storefront's sales channel. With a known default channel the product must be in
 * it; with none known, any channel will do. Null = cannot tell (no channel list was read), which never flags.
 */
export function inSalesChannel(channelIds: ReadonlyArray<string> | null | undefined, defaultChannelId: string | null | undefined): boolean | null {
  if (!channelIds) return null
  return defaultChannelId ? channelIds.includes(defaultChannelId) : channelIds.length > 0
}

export type PriceRaw = {
  amount: number | string
  currency_code: string
  price_list_id?: string | null
  rules_count?: number | null
  min_quantity?: unknown
  max_quantity?: unknown
}

/**
 * The base USD price: the one a shopper sees without a sale. The same definition as the sale list's regular price
 * (`regularAmount` in `lib/sale-prices.ts`): USD, outside every price list, no rules (region, customer group...) and no
 * quantity tier. A price list entry (the Rapid Fire sale list, any other list), a rule-bound price or a quantity tier
 * never counts, so a size that only has one of those has no price. Several candidates would be a data error: the
 * lowest wins, as there. Null when there is none.
 */
export function basePriceUsd(prices: ReadonlyArray<PriceRaw> | null | undefined): number | null {
  const amounts = (prices ?? [])
    .filter(
      (p) =>
        p.currency_code?.toLowerCase() === "usd" &&
        !p.price_list_id &&
        !p.rules_count &&
        (p.min_quantity === null || p.min_quantity === undefined) &&
        (p.max_quantity === null || p.max_quantity === undefined)
    )
    .map((p) => Number(p.amount))
    .filter((n) => Number.isFinite(n))
  return amounts.length ? Math.min(...amounts) : null
}

export function sizeHasPrice(usd: number | null | undefined): boolean {
  return typeof usd === "number" && usd > 0
}

/**
 * Lab fields the rules read: the stored profile merged with its metadata (`data_source`). Read as unknown and checked
 * here, so a value that is not the expected type never counts as a measurement.
 */
export type LabFacts = {
  thc_percentage?: unknown
  thc_mg_per_unit?: unknown
  thc_mg_total?: unknown
  cbd_percentage?: unknown
  cbd_mg_per_unit?: unknown
  cbd_mg_total?: unknown
  coa_url?: unknown
  lab_tested_at?: unknown
  data_source?: unknown
}

const numberOrNull = (value: unknown): number | null => (typeof value === "number" ? value : null)
const textOrNull = (value: unknown): string | null =>
  typeof value === "string" ? value : value instanceof Date ? value.toISOString().slice(0, 10) : null

/**
 * A potency number that is real: a THC-family value that is not the old import's placeholder zero. This is the
 * completeness "potency" check, so a zero with no lab record is not a measurement.
 */
export function hasPotencyNumber(lab: LabFacts): boolean {
  const numbers: Record<string, number | null> = {}
  for (const field of POTENCY_NUMBER_FIELDS) numbers[field] = numberOrNull(lab[field])
  if (Object.values(numbers).every((v) => v === null)) return false
  return !isPlaceholderZero({
    ...numbers,
    coa_url: textOrNull(lab.coa_url),
    lab_tested_at: textOrNull(lab.lab_tested_at),
    data_source: textOrNull(lab.data_source),
  } as never)
}

/**
 * Lab data a certificate backs, with real numbers on file: the `isCoaBacked` rule (lib/lab-data/agent-signals) plus
 * a potency number. A link alone, a test date alone, or numbers typed by hand or imported in bulk are not proof.
 */
export function isCertificateBackedLab(lab: LabFacts, appliedExtraction: boolean): boolean {
  const backed = isCoaBacked({
    state: { coa_url: textOrNull(lab.coa_url), lab_tested_at: textOrNull(lab.lab_tested_at) } as never,
    meta: { data_source: textOrNull(lab.data_source) as never },
    appliedExtraction,
  })
  return backed && hasPotencyNumber(lab)
}

export type VariantRaw = {
  id: string
  title: string
  manage_inventory?: boolean | null
  prices?: ReadonlyArray<PriceRaw> | null
}

export type VariantFact = { id: string; title: string; usd_price: number | null; stock: SizeStock }

export type ProductRuleFacts = {
  kind: KindInfo
  /** Lab data does not apply to merch and accessories (the Lab data page's own test). */
  lab_applicable: boolean
  coa_backed: boolean
  variants: VariantFact[]
}

/**
 * Every per-product answer the surfaces share, from the same raw product: the category decides whether lab data
 * applies (the same detection the Lab data page uses), the certificate rule, and each size's base price and stock.
 */
export function productRuleFacts(input: {
  categories: ReadonlyArray<string | null | undefined>
  product_type: string | null
  lab: LabFacts
  appliedExtraction: boolean
  variants: ReadonlyArray<VariantRaw>
  stock: ReadonlyMap<string, SizeStock>
}): ProductRuleFacts {
  const kind = detectProductKind({ categories: [...input.categories], productType: input.product_type })
  return {
    kind,
    lab_applicable: kind.kind !== "none",
    coa_backed: isCertificateBackedLab(input.lab, input.appliedExtraction),
    variants: input.variants.map((v) => ({
      id: v.id,
      title: v.title,
      usd_price: basePriceUsd(v.prices),
      stock: variantStock(v, input.stock),
    })),
  }
}

export type PhotoStatus = {
  has_thumbnail: boolean
  images_without_alt: number
  /** Done only with a thumbnail AND alt text on every photo: a photo a screen reader cannot describe is not finished. */
  done: boolean
}

/** The photo question, answered once for the publish checklist and the health report. */
export function photoStatus(input: {
  thumbnail: string | null | undefined
  images: ReadonlyArray<{ alt: string | null | undefined }>
}): PhotoStatus {
  const has_thumbnail = Boolean(input.thumbnail?.trim())
  const images_without_alt = input.images.filter((img) => !img.alt?.trim()).length
  return { has_thumbnail, images_without_alt, done: has_thumbnail && images_without_alt === 0 }
}
