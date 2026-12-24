import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261015113604 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "strain_profile" add column if not exists "effects_source" text check ("effects_source" in ('staff', 'ai_suggested')) not null default 'staff', add column if not exists "effects_suggested_at" timestamptz null, add column if not exists "effects_model" text null;`)
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "strain_profile" drop column if exists "effects_source", drop column if exists "effects_suggested_at", drop column if exists "effects_model";`)
  }

}
