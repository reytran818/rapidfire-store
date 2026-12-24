import { model } from "@medusajs/framework/utils"

// One row per uploaded restock file. `preview` holds the parsed, matched rows
// shown to staff (re-validated against live stock at apply time, never
// trusted); `applied` holds what apply actually wrote, which rollback reads.
// Logic: src/lib/inventory/restock.
const StockImport = model
  .define("stock_import", {
    id: model.id({ prefix: "stkimp" }).primaryKey(),
    file_name: model.text(),
    file_type: model.text(),
    // Default mode for rows without their own: set (exact) or add (receive).
    mode: model.text(),
    location_id: model.text(),
    status: model.enum(["previewed", "applied", "rolled_back", "failed"]).default("previewed"),
    content_sha256: model.text(),
    preview: model.json(),
    summary: model.json(),
    applied: model.json().nullable(),
    rollback: model.json().nullable(),
    created_by: model.text().nullable(),
    applied_by: model.text().nullable(),
    applied_at: model.dateTime().nullable(),
    rolled_back_by: model.text().nullable(),
    rolled_back_at: model.dateTime().nullable(),
  })

export default StockImport
