import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261011051532 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "deal" ("id" text not null, "title" text not null, "description" text null, "status" text check ("status" in ('draft', 'active')) not null default 'draft', "category_handles" jsonb not null, "variations" jsonb not null, "default_variation_index" integer not null default 0, "max_per_strain" integer not null default 1, "low_stock_threshold" integer null, "sort_order" integer not null default 0, "excluded" jsonb null, "legacy_id" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "deal_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_deal_deleted_at" ON "deal" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "deals_setting" ("key" text not null, "first_order_free_shipping_enabled" boolean not null default false, "first_order_min_subtotal_cents" integer not null default 4900, "crypto_discount_enabled" boolean not null default false, "crypto_discount_percent" real not null default 5, "cashapp_fee_enabled" boolean not null default false, "cashapp_fee_percent" real not null default 5, "promotion_caps_enabled" boolean not null default true, "promotion_caps" jsonb not null default '[{"code":"FIRE20","max_discount_cents":10000}]', "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "deals_setting_pkey" primary key ("key"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_deals_setting_deleted_at" ON "deals_setting" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "deal" cascade;`);

    this.addSql(`drop table if exists "deals_setting" cascade;`);
  }

}
