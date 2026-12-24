import { model } from "@medusajs/framework/utils"

// A mix-and-match deal (imported from the previous app's `deals`, as drafts). The id is the old
// slug ("build-your-own-oz"). `variations` is an array of
// { category_handle?, total_units, denomination_per_unit, unit_label, denomination_label?, fixed_price_cents? }.
const Deal = model.define("deal", {
  id: model.text().primaryKey(),
  title: model.text(),
  description: model.text().nullable(),
  // "draft" deals are invisible to shoppers; "active" deals are on the Deals page and can be added to a cart.
  status: model.enum(["draft", "active"]).default("draft"),
  // Category handles whose products qualify (flower, extracts, edibles, pre-rolls ...).
  category_handles: model.json(),
  variations: model.json(),
  default_variation_index: model.number().default(0),
  max_per_strain: model.number().default(1),
  // When a size's available stock is at or below this, only one unit per strain may be chosen.
  low_stock_threshold: model.number().nullable(),
  sort_order: model.number().default(0),
  // { tiers?, subcategories?, product_types?, bases?, brands? } keyed exclusions (all empty today).
  excluded: model.json().nullable(),
  legacy_id: model.text().nullable(),
})

export default Deal
