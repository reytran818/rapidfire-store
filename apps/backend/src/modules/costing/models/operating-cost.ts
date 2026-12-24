import { model } from "@medusajs/framework/utils"

// A recurring running cost: a virtual assistant or staff member (kind "va"), or software, rent, overhead, fees.
// Pay lives ONLY here: never on a store login, never in staff metadata.
const OperatingCost = model.define("operating_cost", {
  id: model.id({ prefix: "opcost" }).primaryKey(),
  kind: model.enum(["va", "other"]).default("other"),
  name: model.text(),
  basis: model.enum(["monthly", "weekly", "hourly", "yearly", "daily", "percent_of_sales"]).default("monthly"),
  // Micro-cents per period; for percent_of_sales, basis points (1% = 100).
  amount: model.bigNumber(),
  hours_per_week: model.float().nullable(),
  start_date: model.text(),
  end_date: model.text().nullable(),
  note: model.text().nullable(),
})

export default OperatingCost
