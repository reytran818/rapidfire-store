import { model } from "@medusajs/framework/utils"

// Model spend per calendar month (UTC) for smart search, in micro-dollars; one row per month,
// added to with an atomic upsert by src/lib/search/budget.ts. The table comes from the raw SQL
// migration (src/lib/search/schema-sql.ts is the single source); this model only declares it so the
// module owns the migration. Do not run `medusa db:generate` for it.
const SmartSearchBudget = model.define("smart_search_budget", {
  month: model.text().primaryKey(),
  micro_usd: model.bigNumber(),
  calls: model.number(),
})

export default SmartSearchBudget
