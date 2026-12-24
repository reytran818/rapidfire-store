import { DealConfig, unitLabelOf, variationLabel } from "./config"

// Public output is an allow-list: only these deal fields reach the store API.
export function publicDeal(deal: DealConfig) {
  return {
    id: deal.id,
    title: deal.title,
    description: deal.description ?? null,
    category_handles: deal.category_handles,
    default_variation_index: deal.default_variation_index,
    max_per_strain: deal.max_per_strain,
    sort_order: deal.sort_order,
    variations: deal.variations.map((v, index) => ({
      index,
      label: variationLabel(v),
      unit_label: unitLabelOf(v),
      total_units: v.total_units,
      denomination_per_unit: v.denomination_per_unit,
      category_handle: v.category_handle ?? null,
      fixed_price_cents: v.fixed_price_cents ?? null,
    })),
  }
}
