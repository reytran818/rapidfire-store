import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010181559 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "lab_import" ("id" text not null, "file_name" text not null, "file_type" text check ("file_type" in ('csv', 'xlsx')) not null, "status" text check ("status" in ('previewed', 'applying', 'applied', 'failed', 'rolled_back')) not null, "created_by" text null, "applied_by" text null, "applied_at" timestamptz null, "rolled_back_by" text null, "rolled_back_at" timestamptz null, "counts" jsonb not null default '{}', "rows" jsonb not null default '{}', "changes" jsonb null, "rollback_report" jsonb null, "error" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "lab_import_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_lab_import_deleted_at" ON "lab_import" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`alter table if exists "strain_profile" add column if not exists "potency_unit" text check ("potency_unit" in ('percent', 'mg')) null, add column if not exists "thc_mg_per_unit" real null, add column if not exists "cbd_mg_per_unit" real null, add column if not exists "thc_mg_total" real null, add column if not exists "cbd_mg_total" real null, add column if not exists "total_cannabinoids_percentage" real null, add column if not exists "lab_name" text null, add column if not exists "lab_tested_at" timestamptz null, add column if not exists "lab_batch_id" text null, add column if not exists "coa_url" text null, add column if not exists "data_source" text check ("data_source" in ('manual', 'bulk_upload')) null, add column if not exists "updated_by" text null, add column if not exists "lab_updated_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "lab_import" cascade;`);

    this.addSql(`alter table if exists "strain_profile" drop column if exists "potency_unit", drop column if exists "thc_mg_per_unit", drop column if exists "cbd_mg_per_unit", drop column if exists "thc_mg_total", drop column if exists "cbd_mg_total", drop column if exists "total_cannabinoids_percentage", drop column if exists "lab_name", drop column if exists "lab_tested_at", drop column if exists "lab_batch_id", drop column if exists "coa_url", drop column if exists "data_source", drop column if exists "updated_by", drop column if exists "lab_updated_at";`);
  }

}
