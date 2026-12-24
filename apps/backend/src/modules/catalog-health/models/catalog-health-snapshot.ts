import { model } from "@medusajs/framework/utils"

// One row per Los Angeles week (Monday): the catalog health summary as it stood when the weekly job ran, so the
// report has a trend. Counts only: no product ids, titles or any customer data. STAFF ONLY (no link, nothing in
// api/store). `summary` is flag -> number of PUBLISHED products carrying it; `draft_summary` the same for drafts.
const CatalogHealthSnapshot = model
  .define("catalog_health_snapshot", {
    id: model.id({ prefix: "chsn" }).primaryKey(),
    week_key: model.text(),
    taken_at: model.dateTime(),
    counts: model.json(),
    published_checked: model.number(),
    published_with_issues: model.number(),
    summary: model.json(),
    draft_checked: model.number(),
    draft_with_issues: model.number(),
    draft_summary: model.json(),
  })
  .indexes([{ on: ["week_key"], unique: true }])

export default CatalogHealthSnapshot
