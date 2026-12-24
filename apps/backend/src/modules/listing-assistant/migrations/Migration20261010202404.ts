import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010202404 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "listing_generation" ("id" text not null, "kind" text check ("kind" in ('draft', 'group')) not null default 'draft', "status" text check ("status" in ('running', 'succeeded', 'failed', 'applied', 'discarded')) not null, "created_by" text null, "product_id" text null, "batch_id" text null, "images" jsonb null, "image_count" integer not null default 0, "model" text not null, "served_model" text null, "prompt_version" text not null, "request_id" text null, "write_request_id" text null, "stop_reason" text null, "refusal_category" text null, "input_tokens" integer not null default 0, "output_tokens" integer not null default 0, "cache_creation_input_tokens" integer not null default 0, "cache_read_input_tokens" integer not null default 0, "usage" jsonb null, "cost_usd" real not null default 0, "reserved_usd" real not null default 0, "price_table_date" text null, "output" jsonb null, "write_output" jsonb null, "compliance" jsonb null, "error_code" text null, "error" text null, "applied_by" text null, "applied_at" timestamptz null, "applied_product_id" text null, "applied_action" text null, "applied_changes" jsonb null, "warnings_reviewed_by" text null, "warnings_reviewed_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "listing_generation_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_listing_generation_deleted_at" ON "listing_generation" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_listing_generation_created_at" ON "listing_generation" ("created_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_listing_generation_product_id" ON "listing_generation" ("product_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_listing_generation_applied_product_id" ON "listing_generation" ("applied_product_id") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "listing_generation" cascade;`);
  }

}
