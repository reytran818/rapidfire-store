import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261203083744 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "shipping_assignment" drop constraint if exists "shipping_assignment_order_id_unique";`);
    this.addSql(`alter table if exists "shipping_account" drop constraint if exists "shipping_account_title_unique";`);
    this.addSql(`create table if not exists "shipping_account" ("id" text not null, "title" text not null, "carrier" text not null, "nickname" text null, "reference" text null, "status" text check ("status" in ('active', 'paused', 'retired')) not null default 'active', "notes" text null, "created_by" text null, "updated_by" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "shipping_account_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_shipping_account_deleted_at" ON "shipping_account" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_shipping_account_title_unique" ON "shipping_account" ("title") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "shipping_assignment" ("id" text not null, "order_id" text not null, "order_display_id" integer null, "account_id" text not null, "order_customer_id" text null, "customer_id" text null, "email_digest" text null, "phone_digest" text null, "address_digest" text null, "match_basis" text not null, "match_reasons" text null, "matched_order_id" text null, "is_override" boolean not null default false, "reason" text null, "source" text check ("source" in ('staff', 'backfill')) not null default 'staff', "assigned_by" text null, "superseded_at" timestamptz null, "superseded_by" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "shipping_assignment_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_shipping_assignment_deleted_at" ON "shipping_assignment" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_shipping_assignment_order_id_unique" ON "shipping_assignment" ("order_id") WHERE superseded_at IS NULL AND deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_shipping_assignment_account_id" ON "shipping_assignment" ("account_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_shipping_assignment_customer_id" ON "shipping_assignment" ("customer_id") WHERE customer_id IS NOT NULL AND deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_shipping_assignment_order_customer_id" ON "shipping_assignment" ("order_customer_id") WHERE order_customer_id IS NOT NULL AND deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_shipping_assignment_email_digest" ON "shipping_assignment" ("email_digest") WHERE email_digest IS NOT NULL AND deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_shipping_assignment_phone_digest" ON "shipping_assignment" ("phone_digest") WHERE phone_digest IS NOT NULL AND deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_shipping_assignment_address_digest" ON "shipping_assignment" ("address_digest") WHERE address_digest IS NOT NULL AND deleted_at IS NULL;`);

    this.addSql(`create table if not exists "shipping_reassignment" ("id" text not null, "person_keys" jsonb not null, "customer_ids" jsonb not null, "from_account_id" text null, "to_account_id" text not null, "reason" text not null, "created_by" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "shipping_reassignment_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_shipping_reassignment_deleted_at" ON "shipping_reassignment" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "shipping_account" cascade;`);

    this.addSql(`drop table if exists "shipping_assignment" cascade;`);

    this.addSql(`drop table if exists "shipping_reassignment" cascade;`);
  }

}
