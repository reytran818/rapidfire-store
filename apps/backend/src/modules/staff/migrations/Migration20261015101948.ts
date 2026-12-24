import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261015101948 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "staff_api_key_role" drop constraint if exists "staff_api_key_role_api_key_id_unique";`);
    this.addSql(`create table if not exists "staff_api_key_role" ("id" text not null, "api_key_id" text not null, "role" text not null, "assigned_by" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "staff_api_key_role_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_staff_api_key_role_deleted_at" ON "staff_api_key_role" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_staff_api_key_role_api_key_id_unique" ON "staff_api_key_role" ("api_key_id") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "staff_api_key_role" cascade;`);
  }

}
