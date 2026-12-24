import { model } from "@medusajs/framework/utils"

// How one sellable size (variant) is made: bought ready to sell, or packaged in house.
const CostSizeProfile = model.define("cost_size_profile", {
  id: model.id({ prefix: "costsp" }).primaryKey(),
  variant_id: model.text(),
  mode: model.enum(["prepackaged", "in_house"]).default("prepackaged"),
  // In-house units sold from their own pack pool: the bulk inventory item they are made from, and the half-grams used.
  bulk_inventory_item_id: model.text().nullable(),
  bulk_half_grams_per_unit: model.number().nullable(),
  labour_micro: model.bigNumber().nullable(),
  // [{ material_id, quantity }]
  materials: model.json().nullable(),
})

export default CostSizeProfile
