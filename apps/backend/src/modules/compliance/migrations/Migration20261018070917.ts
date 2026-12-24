import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261018070917 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "compliance_date" ("id" text not null, "kind" text check ("kind" in ('sales_tax_filing', 'licence_expiry', 'licence_renewal', 'other')) not null, "title" text not null, "due_date" text not null, "notes" text null, "done" boolean not null default false, "done_at" timestamptz null, "done_by" text null, "created_by" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "compliance_date_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_compliance_date_deleted_at" ON "compliance_date" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_compliance_date_due_date" ON "compliance_date" ("due_date") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "compliance_date" cascade;`);
  }

}
