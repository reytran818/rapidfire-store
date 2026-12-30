import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261229225610 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "size_comparison" ("key" text not null, "enabled" boolean not null default true, "minimum_cents" integer not null default 100, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "size_comparison_pkey" primary key ("key"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_size_comparison_deleted_at" ON "size_comparison" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "size_comparison" cascade;`);
  }

}
