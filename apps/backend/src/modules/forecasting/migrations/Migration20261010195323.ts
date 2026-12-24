import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010195323 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "search_demand" drop constraint if exists "search_demand_day_query_unique";`);
    this.addSql(`alter table if exists "forecast_stock_day" drop constraint if exists "forecast_stock_day_inventory_item_id_day_unique";`);
    this.addSql(`alter table if exists "forecast_setting" drop constraint if exists "forecast_setting_scope_unique";`);
    this.addSql(`alter table if exists "forecast_brief" drop constraint if exists "forecast_brief_week_key_unique";`);
    this.addSql(`create table if not exists "forecast_brief" ("id" text not null, "week_key" text not null, "run_id" text null, "built_at" timestamptz not null, "source" text check ("source" in ('ai', 'deterministic')) not null, "text" text not null, "deterministic_text" text not null, "facts" jsonb not null, "ai" jsonb null, "email" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "forecast_brief_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_forecast_brief_deleted_at" ON "forecast_brief" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_forecast_brief_week_key_unique" ON "forecast_brief" ("week_key") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "forecast_item" ("id" text not null, "run_id" text not null, "inventory_item_id" text not null, "product_id" text not null, "brand_slug" text null, "category_id" text null, "needs_reorder" boolean not null default false, "confidence" text not null, "suggested_qty" integer not null default 0, "days_of_cover" real null, "flags" text[] not null default '{}', "data" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "forecast_item_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_forecast_item_deleted_at" ON "forecast_item" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_forecast_item_run_id" ON "forecast_item" ("run_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_forecast_item_run_id_product_id" ON "forecast_item" ("run_id", "product_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_forecast_item_inventory_item_id" ON "forecast_item" ("inventory_item_id") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "forecast_run" ("id" text not null, "built_at" timestamptz not null, "trigger" text not null, "item_count" integer not null, "duration_ms" integer not null, "summary" jsonb not null, "settings" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "forecast_run_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_forecast_run_deleted_at" ON "forecast_run" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_forecast_run_built_at" ON "forecast_run" ("built_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "forecast_setting" ("id" text not null, "scope" text not null, "data" jsonb not null, "updated_by" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "forecast_setting_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_forecast_setting_deleted_at" ON "forecast_setting" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_forecast_setting_scope_unique" ON "forecast_setting" ("scope") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "forecast_stock_day" ("id" text not null, "inventory_item_id" text not null, "day" text not null, "stocked" integer not null, "reserved" integer not null, "available" integer not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "forecast_stock_day_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_forecast_stock_day_deleted_at" ON "forecast_stock_day" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_forecast_stock_day_inventory_item_id_day_unique" ON "forecast_stock_day" ("inventory_item_id", "day") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_forecast_stock_day_day" ON "forecast_stock_day" ("day") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "search_demand" ("id" text not null, "day" text not null, "query" text not null, "searches" integer not null default 0, "zero_result" integer not null default 0, "low_result" integer not null default 0, "last_hit_count" integer not null default 0, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "search_demand_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_search_demand_deleted_at" ON "search_demand" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_search_demand_day_query_unique" ON "search_demand" ("day", "query") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_search_demand_day" ON "search_demand" ("day") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "forecast_brief" cascade;`);

    this.addSql(`drop table if exists "forecast_item" cascade;`);

    this.addSql(`drop table if exists "forecast_run" cascade;`);

    this.addSql(`drop table if exists "forecast_setting" cascade;`);

    this.addSql(`drop table if exists "forecast_stock_day" cascade;`);

    this.addSql(`drop table if exists "search_demand" cascade;`);
  }

}
