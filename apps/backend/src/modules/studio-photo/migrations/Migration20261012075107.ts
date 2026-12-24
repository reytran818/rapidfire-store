import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261012075107 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "studio_photo_state" drop constraint if exists "studio_photo_state_product_id_unique";`);
    this.addSql(`create table if not exists "studio_photo_state" ("id" text not null, "product_id" text not null, "data" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "studio_photo_state_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_studio_photo_state_deleted_at" ON "studio_photo_state" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_studio_photo_state_product_id_unique" ON "studio_photo_state" ("product_id") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "studio_photo_state" cascade;`);
  }

}
