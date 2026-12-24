import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010192630 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "coa_extraction" ("id" text not null, "status" text check ("status" in ('running', 'succeeded', 'failed', 'applied')) not null, "created_by" text null, "product_id" text null, "file_id" text not null, "file_name" text not null, "file_url" text null, "media_type" text null, "file_size" integer null, "file_sha256" text null, "model" text not null, "served_model" text null, "prompt_version" text not null, "request_id" text null, "stop_reason" text null, "refusal_category" text null, "input_tokens" integer not null default 0, "output_tokens" integer not null default 0, "cache_creation_input_tokens" integer not null default 0, "cache_read_input_tokens" integer not null default 0, "usage" jsonb null, "cost_usd" real not null default 0, "reserved_usd" real not null default 0, "price_table_date" text null, "output" jsonb null, "error_code" text null, "error" text null, "applied_by" text null, "applied_at" timestamptz null, "applied_product_id" text null, "applied_changes" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "coa_extraction_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_coa_extraction_deleted_at" ON "coa_extraction" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`alter table if exists "strain_profile" drop constraint if exists "strain_profile_data_source_check";`);

    this.addSql(`alter table if exists "strain_profile" add constraint "strain_profile_data_source_check" check("data_source" in ('manual', 'bulk_upload', 'coa_ai'));`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "coa_extraction" cascade;`);

    this.addSql(`alter table if exists "strain_profile" drop constraint if exists "strain_profile_data_source_check";`);

    this.addSql(`alter table if exists "strain_profile" add constraint "strain_profile_data_source_check" check("data_source" in ('manual', 'bulk_upload'));`);
  }

}
