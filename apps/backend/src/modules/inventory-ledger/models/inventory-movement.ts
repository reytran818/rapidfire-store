import { model } from "@medusajs/framework/utils"

// One row per change to a stock level (inventory item x location): append-only.
// `*_before` of a row always equals `*_after` of the previous row of the same
// level (the writer holds a per-level advisory lock). Rows are never updated or
// deleted: a database trigger (see the migration) refuses both.
// Logic: src/lib/inventory (ledger.ts, reasons.ts).
const InventoryMovement = model
  .define("inventory_movement", {
    id: model.id({ prefix: "invmv" }).primaryKey(),
    inventory_item_id: model.text(),
    location_id: model.text(),
    // Snapshot for display after an item is renamed or deleted.
    sku: model.text().nullable(),
    item_title: model.text().nullable(),
    // See MOVEMENT_REASONS in src/lib/inventory/reasons.ts.
    reason: model.text(),
    // event: a Medusa inventory/order event; tool: one of our own write paths;
    // job: the reconcile job; script: a one-off script.
    source: model.text().default("event"),
    stocked_before: model.number(),
    stocked_after: model.number(),
    reserved_before: model.number(),
    reserved_after: model.number(),
    // Admin user id for staff actions; null for the system or a customer order.
    actor_id: model.text().nullable(),
    order_id: model.text().nullable(),
    import_id: model.text().nullable(),
    // Free reference (return id, reservation id, ...).
    ref: model.text().nullable(),
    note: model.text().nullable(),
    metadata: model.json().nullable(),
  })
  // No model-level indexes: the DML adds `where deleted_at is null` to every one, and this table is never
  // soft-deleted, so no query could use them. The real (full) indexes are created in the migration.

export default InventoryMovement
