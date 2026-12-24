import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261017101251 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "cost_average" ("inventory_item_id" text not null, "value_micro" numeric not null, "units" integer not null, "last_receipt_id" text null, "last_supplier" text null, "raw_value_micro" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "cost_average_pkey" primary key ("inventory_item_id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cost_average_deleted_at" ON "cost_average" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "cost_material" ("id" text not null, "name" text not null, "unit_micro" numeric null, "active" boolean not null default true, "raw_unit_micro" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "cost_material_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cost_material_deleted_at" ON "cost_material" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "cost_production" ("id" text not null, "bulk_inventory_item_id" text not null, "pool_inventory_item_id" text not null, "quantity" integer not null, "bulk_half_grams" integer not null, "total_micro" numeric not null, "parts" jsonb null, "status" text check ("status" in ('made', 'undone')) not null default 'made', "actor_id" text null, "undone_by" text null, "undone_at" timestamptz null, "raw_total_micro" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "cost_production_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cost_production_deleted_at" ON "cost_production" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "cost_receipt" ("id" text not null, "inventory_item_id" text not null, "import_id" text null, "production_id" text null, "kind" text check ("kind" in ('receipt', 'undo')) not null default 'receipt', "costed" boolean not null default true, "units" integer not null, "total_micro" numeric not null, "before_value_micro" numeric null, "before_units" integer null, "after_value_micro" numeric null, "after_units" integer null, "supplier" text null, "cost_note" text null, "actor_id" text null, "reverses_id" text null, "raw_total_micro" jsonb not null, "raw_before_value_micro" jsonb null, "raw_after_value_micro" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "cost_receipt_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cost_receipt_deleted_at" ON "cost_receipt" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "cost_sale_snapshot" ("id" text not null, "order_id" text not null, "line_item_id" text not null, "variant_id" text null, "product_id" text null, "quantity" integer not null, "cost_micro" numeric null, "parts" jsonb null, "supplier" text null, "reason" text null, "raw_cost_micro" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "cost_sale_snapshot_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cost_sale_snapshot_deleted_at" ON "cost_sale_snapshot" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "cost_size_profile" ("id" text not null, "variant_id" text not null, "mode" text check ("mode" in ('prepackaged', 'in_house')) not null default 'prepackaged', "bulk_inventory_item_id" text null, "bulk_half_grams_per_unit" integer null, "labour_micro" numeric null, "materials" jsonb null, "raw_labour_micro" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "cost_size_profile_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cost_size_profile_deleted_at" ON "cost_size_profile" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "delivery_cost_rule" ("id" text not null, "area" text null, "option_id" text null, "cost_cents" integer not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "delivery_cost_rule_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_delivery_cost_rule_deleted_at" ON "delivery_cost_rule" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "operating_cost" ("id" text not null, "kind" text check ("kind" in ('va', 'other')) not null default 'other', "name" text not null, "basis" text check ("basis" in ('monthly', 'weekly', 'hourly', 'yearly', 'daily', 'percent_of_sales')) not null default 'monthly', "amount" numeric not null, "hours_per_week" real null, "start_date" text not null, "end_date" text null, "note" text null, "raw_amount" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "operating_cost_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_operating_cost_deleted_at" ON "operating_cost" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "order_delivery_cost" ("id" text not null, "order_id" text not null, "override_cents" integer null, "cost_cents" integer null, "source" text not null default 'none', "area" text null, "option_id" text null, "snapshot_at" timestamptz null, "actor_id" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "order_delivery_cost_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_order_delivery_cost_deleted_at" ON "order_delivery_cost" ("deleted_at") WHERE deleted_at IS NULL;`);

    // Uniqueness and lookups the generated schema does not declare.
    this.addSql(`create unique index if not exists "UQ_cost_sale_snapshot_line_item" on "cost_sale_snapshot" ("line_item_id") where deleted_at is null;`);
    this.addSql(`create index if not exists "IDX_cost_sale_snapshot_order" on "cost_sale_snapshot" ("order_id") where deleted_at is null;`);
    this.addSql(`create unique index if not exists "UQ_cost_size_profile_variant" on "cost_size_profile" ("variant_id") where deleted_at is null;`);
    this.addSql(`create unique index if not exists "UQ_order_delivery_cost_order" on "order_delivery_cost" ("order_id") where deleted_at is null;`);
    this.addSql(`create index if not exists "IDX_cost_receipt_item" on "cost_receipt" ("inventory_item_id", "created_at");`);
    this.addSql(`create index if not exists "IDX_cost_receipt_import" on "cost_receipt" ("import_id") where import_id is not null;`);

    // Receipts and sale snapshots are history: refuse UPDATE and DELETE. Maintenance that must change them disables the trigger on purpose.
    this.addSql(`create or replace function costing_refuse_change() returns trigger language plpgsql as $$ begin raise exception '% is append-only', tg_table_name; end $$;`);
    this.addSql(`drop trigger if exists "cost_receipt_append_only" on "cost_receipt";`);
    this.addSql(`create trigger "cost_receipt_append_only" before update or delete on "cost_receipt" for each row execute function costing_refuse_change();`);
    this.addSql(`drop trigger if exists "cost_sale_snapshot_append_only" on "cost_sale_snapshot";`);
    this.addSql(`create trigger "cost_sale_snapshot_append_only" before update or delete on "cost_sale_snapshot" for each row execute function costing_refuse_change();`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop trigger if exists "cost_receipt_append_only" on "cost_receipt";`);
    this.addSql(`drop trigger if exists "cost_sale_snapshot_append_only" on "cost_sale_snapshot";`);
    this.addSql(`drop function if exists costing_refuse_change();`);
    this.addSql(`drop table if exists "cost_average" cascade;`);

    this.addSql(`drop table if exists "cost_material" cascade;`);

    this.addSql(`drop table if exists "cost_production" cascade;`);

    this.addSql(`drop table if exists "cost_receipt" cascade;`);

    this.addSql(`drop table if exists "cost_sale_snapshot" cascade;`);

    this.addSql(`drop table if exists "cost_size_profile" cascade;`);

    this.addSql(`drop table if exists "delivery_cost_rule" cascade;`);

    this.addSql(`drop table if exists "operating_cost" cascade;`);

    this.addSql(`drop table if exists "order_delivery_cost" cascade;`);
  }

}
