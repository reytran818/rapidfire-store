import { MedusaError } from "@medusajs/framework/utils"

// Mix-and-match deals (previous app's `deals`, 6 of them). Pricing is NOT a Medusa promotion: the old
// rule is "the average, over the distinct products picked, of each product's price for the WHOLE
// bundle amount, rounded up to the next $5" (or a fixed price), which no promotion can express
// (DECISIONS.md "Mix-and-match deals are priced by the server, not by a promotion").

export type DealVariation = {
  category_handle?: string | null
  /** How many units the shopper picks, e.g. 8. */
  total_units: number
  /** Size of one unit in the category's own denomination, e.g. 0.125 (oz), 1 (g), 1 (unit). */
  denomination_per_unit: number
  /** "oz", "g" or "unit". */
  unit_label: string
  /** Shown instead of the number when set, e.g. "1/8". */
  denomination_label?: string | null
  /** When set, the bundle costs exactly this (the old app's "default price"). */
  fixed_price_cents?: number | null
}

/** Most bundles one bag may hold (enforced when adding and again by the completion guard). */
export const MAX_BUNDLES_PER_CART = 5

export type DealStatus = "draft" | "active"

export type DealConfig = {
  id: string
  title: string
  description?: string | null
  status: DealStatus
  category_handles: string[]
  variations: DealVariation[]
  default_variation_index: number
  max_per_strain: number
  low_stock_threshold?: number | null
  sort_order: number
  excluded?: Record<string, string[]> | null
  /** Last edit; part of the signed bundle claim so an unpaid bag is refused after the deal changed. */
  updated_at?: Date | string | null
}

/** Total amount of a variation, in the category's denomination (8 x 0.125 = 1 oz). */
export function bundleAmount(variation: Pick<DealVariation, "total_units" | "denomination_per_unit">): number {
  // Round to 6 places: 8 * 0.125 and 3 * 1 are exact, but 7 * 0.1 is not.
  return Math.round(variation.total_units * variation.denomination_per_unit * 1e6) / 1e6
}

/** Human label of one unit, "1/8 oz", "1 g", "1 unit". */
export function unitLabelOf(variation: DealVariation): string {
  const size = variation.denomination_label?.trim() || String(variation.denomination_per_unit)
  const unit = variation.unit_label === "unit" && variation.denomination_per_unit === 1 ? "unit" : variation.unit_label
  return `${size} ${unit}`
}

/** "8 x 1/8 oz" */
export function variationLabel(variation: DealVariation): string {
  return `${variation.total_units} x ${unitLabelOf(variation)}`
}

export function validateDealVariations(raw: unknown[]): DealVariation[] {
  const out: DealVariation[] = []
  for (const entry of raw) {
    const v = entry as Record<string, unknown>
    const total = Number(v.total_units)
    const per = Number(v.denomination_per_unit)
    const fixed = v.fixed_price_cents === null || v.fixed_price_cents === undefined ? null : Math.round(Number(v.fixed_price_cents))
    if (!Number.isInteger(total) || total < 1 || total > 50) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "total_units must be a whole number from 1 to 50")
    }
    if (!Number.isFinite(per) || per <= 0 || per > 1000) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "denomination_per_unit must be a positive number")
    }
    if (fixed !== null && (!Number.isFinite(fixed) || fixed <= 0 || fixed > 10_000_000)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "fixed_price_cents must be more than zero (leave it empty to price the deal by the usual rule)")
    }
    const unit = String(v.unit_label ?? "").trim()
    if (!unit || unit.length > 12) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "unit_label is required")
    }
    out.push({
      category_handle: typeof v.category_handle === "string" && v.category_handle ? v.category_handle : null,
      total_units: total,
      denomination_per_unit: per,
      unit_label: unit,
      denomination_label: typeof v.denomination_label === "string" && v.denomination_label ? v.denomination_label.slice(0, 12) : null,
      fixed_price_cents: fixed,
    })
  }
  return out
}

/** The six deals of the previous app (production export, 2026-10-11). Imported as DRAFTS. */
export const DEAL_SEEDS: Array<Omit<DealConfig, "status"> & { legacy_id?: string }> = [
  {
    id: "build-your-own-oz",
    title: "Build Your Own Oz",
    description: "Select 8 of 1/8 oz (3.5g) or 4 of 1/4 oz (7g), mix strains your way",
    category_handles: ["flower"],
    variations: [
      { category_handle: "flower", total_units: 8, denomination_per_unit: 0.125, unit_label: "oz", denomination_label: "1/8", fixed_price_cents: null },
      { category_handle: "flower", total_units: 4, denomination_per_unit: 0.25, unit_label: "oz", denomination_label: "1/4", fixed_price_cents: null },
    ],
    default_variation_index: 0,
    max_per_strain: 2,
    low_stock_threshold: 3,
    sort_order: 0,
  },
  {
    id: "mix-match-4oz",
    title: "Mix & Match 4 Oz",
    description: "Pick up to 4 oz, 1 oz max per strain",
    category_handles: ["flower"],
    variations: [{ category_handle: "flower", total_units: 4, denomination_per_unit: 1, unit_label: "oz", denomination_label: "1", fixed_price_cents: null }],
    default_variation_index: 0,
    max_per_strain: 1,
    low_stock_threshold: null,
    sort_order: 1,
  },
  {
    id: "extracts-3g",
    title: "3 x 1g Mix & Match",
    description: "Pick 3 extracts, 1g each",
    category_handles: ["extracts"],
    variations: [{ category_handle: "extracts", total_units: 3, denomination_per_unit: 1, unit_label: "g", fixed_price_cents: null }],
    default_variation_index: 0,
    max_per_strain: 1,
    low_stock_threshold: null,
    sort_order: 2,
  },
  {
    id: "extracts-7g",
    title: "7 x 1g Mix & Match",
    description: "Pick 7 extracts, 1g each",
    category_handles: ["extracts"],
    variations: [{ category_handle: "extracts", total_units: 7, denomination_per_unit: 1, unit_label: "g", fixed_price_cents: null }],
    default_variation_index: 0,
    max_per_strain: 1,
    low_stock_threshold: null,
    sort_order: 3,
  },
  {
    id: "edibles-prerolls-5",
    title: "5 x 1 Unit Mix & Match",
    description: "Pick 5 edibles or pre-rolls",
    category_handles: ["edibles", "pre-rolls"],
    variations: [{ category_handle: null, total_units: 5, denomination_per_unit: 1, unit_label: "unit", fixed_price_cents: null }],
    default_variation_index: 0,
    max_per_strain: 1,
    low_stock_threshold: null,
    sort_order: 4,
  },
  {
    id: "edibles-prerolls-10",
    title: "10 x 1 Unit Mix & Match",
    description: "Pick 10 edibles or pre-rolls",
    category_handles: ["edibles", "pre-rolls"],
    variations: [{ category_handle: null, total_units: 10, denomination_per_unit: 1, unit_label: "unit", fixed_price_cents: null }],
    default_variation_index: 0,
    max_per_strain: 1,
    low_stock_threshold: null,
    sort_order: 5,
  },
]

/** The deal's version for the signed claim: its last-edit time, to the millisecond. */
export function dealVersion(deal: Pick<DealConfig, "updated_at">): string {
  const t = deal.updated_at ? new Date(deal.updated_at).getTime() : 0
  return String(Number.isFinite(t) ? t : 0)
}
