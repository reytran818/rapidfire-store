import { model } from "@medusajs/framework/utils"

// One searchable document per published product, rebuilt from the catalog by
// src/lib/search/index-build.ts (never edited by hand or through this service).
//
// The table is created by the raw SQL migration (src/lib/search/schema-sql.ts
// is the single source: pg_trgm, the tsvector column, numeric prices and the
// GIN / trigram indexes cannot be expressed in a DML model). This model only
// declares the table and its key so the module can own the migration; do not
// run `medusa db:generate` for it.
const SmartSearchDoc = model.define("smart_search_doc", {
  product_id: model.text().primaryKey(),
  handle: model.text(),
  title: model.text(),
  doc_hash: model.text(),
})

export default SmartSearchDoc
