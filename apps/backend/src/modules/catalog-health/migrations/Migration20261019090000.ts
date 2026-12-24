import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261019090000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "catalog_health_snapshot" ("id" text not null, "week_key" text not null, "taken_at" timestamptz not null, "counts" jsonb not null, "published_checked" integer not null, "published_with_issues" integer not null, "summary" jsonb not null, "draft_checked" integer not null, "draft_with_issues" integer not null, "draft_summary" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "catalog_health_snapshot_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_catalog_health_snapshot_deleted_at" ON "catalog_health_snapshot" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_catalog_health_snapshot_week_key_unique" ON "catalog_health_snapshot" ("week_key") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "catalog_health_snapshot" cascade;`);
  }

}
