import { model } from "@medusajs/framework/utils"

// Packaging material (jar, lid, label, bag, cone, tube, box, exit bag ...). Changing the price changes FUTURE unit
// costs only: past sales keep their snapshot.
const CostMaterial = model.define("cost_material", {
  id: model.id({ prefix: "costmat" }).primaryKey(),
  name: model.text(),
  unit_micro: model.bigNumber().nullable(),
  active: model.boolean().default(true),
})

export default CostMaterial
