import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261011064858 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`drop index if exists "IDX_inventory_movement_inventory_item_id_location_id_created_at";`);
    this.addSql(`drop index if exists "IDX_inventory_movement_order_id";`);
    this.addSql(`drop index if exists "IDX_inventory_movement_import_id";`);
    this.addSql(`drop index if exists "IDX_inventory_movement_reason_created_at";`);
    this.addSql(`drop index if exists "IDX_inventory_movement_created_at";`);

    this.addSql(`drop index if exists "IDX_stock_import_created_at";`);
    this.addSql(`drop index if exists "IDX_stock_import_status";`);

    // Full (non-partial) indexes: this table is never soft-deleted and no query filters on deleted_at, so the
    // partial indexes the model DSL generates could not be used (every lookup was a sequential scan).
    this.addSql(`create index if not exists "idx_inv_movement_level_time" on "inventory_movement" ("inventory_item_id", "location_id", "created_at" desc, "id" desc);`);
    this.addSql(`create index if not exists "idx_inv_movement_location_time" on "inventory_movement" ("location_id", "created_at");`);
    this.addSql(`create index if not exists "idx_inv_movement_order" on "inventory_movement" ("order_id") where "order_id" is not null;`);
    this.addSql(`create index if not exists "idx_inv_movement_import" on "inventory_movement" ("import_id") where "import_id" is not null;`);
    this.addSql(`create index if not exists "idx_inv_movement_reason_time" on "inventory_movement" ("reason", "created_at");`);
    this.addSql(`create index if not exists "idx_inv_movement_time" on "inventory_movement" ("created_at" desc);`);
    this.addSql(`create index if not exists "idx_stock_import_created" on "stock_import" ("created_at" desc);`);
    this.addSql(`create index if not exists "idx_stock_import_hash_status" on "stock_import" ("content_sha256", "status");`);
  }

  override async down(): Promise<void> {
    for (const name of ["idx_inv_movement_level_time", "idx_inv_movement_location_time", "idx_inv_movement_order", "idx_inv_movement_import", "idx_inv_movement_reason_time", "idx_inv_movement_time", "idx_stock_import_created", "idx_stock_import_hash_status"]) {
      this.addSql(`drop index if exists "${name}";`);
    }
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_inventory_movement_inventory_item_id_location_id_created_at" ON "inventory_movement" ("inventory_item_id", "location_id", "created_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_inventory_movement_order_id" ON "inventory_movement" ("order_id") WHERE order_id is not null AND deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_inventory_movement_import_id" ON "inventory_movement" ("import_id") WHERE import_id is not null AND deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_inventory_movement_reason_created_at" ON "inventory_movement" ("reason", "created_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_inventory_movement_created_at" ON "inventory_movement" ("created_at") WHERE deleted_at IS NULL;`);

    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_stock_import_created_at" ON "stock_import" ("created_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_stock_import_status" ON "stock_import" ("status") WHERE deleted_at IS NULL;`);
  }

}
