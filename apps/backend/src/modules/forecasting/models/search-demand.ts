import { model } from "@medusajs/framework/utils"

// Zero- and low-result searches per normalised query per day (America/Los_Angeles),
// fed by recordSearchDemand() in src/lib/forecasting/search-demand.ts. Queries that
// look like an email address or a phone number are never stored. `source_hashes`
// holds at most a few short keyed hashes of the searching IP or session, only to
// tell whether a query came from more than one source (staff-facing text needs 2+);
// the raw address is never stored.
const SearchDemand = model
  .define("search_demand", {
    id: model.id({ prefix: "srchd" }).primaryKey(),
    day: model.text(),
    query: model.text(),
    searches: model.number().default(0),
    zero_result: model.number().default(0),
    low_result: model.number().default(0),
    last_hit_count: model.number().default(0),
    source_hashes: model.array().default([]),
  })
  .indexes([
    { on: ["day", "query"], unique: true },
    { on: ["day"] },
  ])

export default SearchDemand
