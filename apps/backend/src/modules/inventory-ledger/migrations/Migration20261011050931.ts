import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261011050931 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "inventory_movement" ("id" text not null, "inventory_item_id" text not null, "location_id" text not null, "sku" text null, "item_title" text null, "reason" text not null, "source" text not null default 'event', "stocked_before" integer not null, "stocked_after" integer not null, "reserved_before" integer not null, "reserved_after" integer not null, "actor_id" text null, "order_id" text null, "import_id" text null, "ref" text null, "note" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "inventory_movement_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_inventory_movement_deleted_at" ON "inventory_movement" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_inventory_movement_inventory_item_id_location_id_created_at" ON "inventory_movement" ("inventory_item_id", "location_id", "created_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_inventory_movement_order_id" ON "inventory_movement" ("order_id") WHERE order_id is not null AND deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_inventory_movement_import_id" ON "inventory_movement" ("import_id") WHERE import_id is not null AND deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_inventory_movement_reason_created_at" ON "inventory_movement" ("reason", "created_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_inventory_movement_created_at" ON "inventory_movement" ("created_at") WHERE deleted_at IS NULL;`);

    // Append-only: the ledger refuses UPDATE and DELETE at the database, whatever the application does.
    // (Maintenance that must remove rows, e.g. wiping test data, disables the trigger explicitly.)
    this.addSql(`create or replace function inventory_movement_append_only() returns trigger as $$ begin raise exception 'inventory_movement is append-only'; end; $$ language plpgsql;`);
    this.addSql(`drop trigger if exists inventory_movement_no_update_delete on "inventory_movement";`);
    this.addSql(`create trigger inventory_movement_no_update_delete before update or delete on "inventory_movement" for each row execute function inventory_movement_append_only();`);

    this.addSql(`create table if not exists "stock_import" ("id" text not null, "file_name" text not null, "file_type" text not null, "mode" text not null, "location_id" text not null, "status" text check ("status" in ('previewed', 'applied', 'rolled_back', 'failed')) not null default 'previewed', "content_sha256" text not null, "preview" jsonb not null, "summary" jsonb not null, "applied" jsonb null, "rollback" jsonb null, "created_by" text null, "applied_by" text null, "applied_at" timestamptz null, "rolled_back_by" text null, "rolled_back_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "stock_import_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_stock_import_deleted_at" ON "stock_import" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_stock_import_created_at" ON "stock_import" ("created_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_stock_import_status" ON "stock_import" ("status") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "inventory_movement" cascade;`);
    this.addSql(`drop function if exists inventory_movement_append_only();`);

    this.addSql(`drop table if exists "stock_import" cascade;`);
  }

}
