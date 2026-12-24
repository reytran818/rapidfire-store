import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261016001613 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "delivery_setting" drop constraint if exists "delivery_setting_scope_unique";`);
    this.addSql(`alter table if exists "delivery_payment" drop constraint if exists "delivery_payment_cart_id_unique";`);
    this.addSql(`alter table if exists "delivery_payment" drop constraint if exists "delivery_payment_collection_id_unique";`);
    this.addSql(`alter table if exists "delivery_notice" drop constraint if exists "delivery_notice_source_key_unique";`);
    this.addSql(`alter table if exists "delivery_hold" drop constraint if exists "delivery_hold_order_id_unique";`);
    this.addSql(`alter table if exists "delivery_hold" drop constraint if exists "delivery_hold_cart_id_unique";`);
    this.addSql(`create table if not exists "delivery_hold" ("id" text not null, "cart_id" text not null, "order_id" text null, "zip" text not null, "start" text not null, "end" text not null, "day" text not null, "expires_at" timestamptz null, "released_at" timestamptz null, "needs_attention" boolean not null default false, "attention_reason" text null, "eta" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "delivery_hold_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_delivery_hold_deleted_at" ON "delivery_hold" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_delivery_hold_cart_id_unique" ON "delivery_hold" ("cart_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_delivery_hold_order_id_unique" ON "delivery_hold" ("order_id") WHERE order_id IS NOT NULL AND deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_delivery_hold_start_end" ON "delivery_hold" ("start", "end") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_delivery_hold_day" ON "delivery_hold" ("day") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "delivery_notice" ("id" text not null, "order_id" text not null, "kind" text check ("kind" in ('changed', 'out')) not null default 'changed', "eta" text null, "source_key" text null, "start" text not null, "end" text not null, "sent_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "delivery_notice_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_delivery_notice_deleted_at" ON "delivery_notice" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_delivery_notice_sent_at" ON "delivery_notice" ("sent_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_delivery_notice_source_key_unique" ON "delivery_notice" ("source_key") WHERE source_key IS NOT NULL AND deleted_at IS NULL;`);

    this.addSql(`create table if not exists "delivery_payment" ("id" text not null, "collection_id" text not null, "cart_id" text not null, "enabled" boolean not null default true, "zip" text not null, "start" text not null, "end" text not null, "day" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "delivery_payment_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_delivery_payment_deleted_at" ON "delivery_payment" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_delivery_payment_collection_id_unique" ON "delivery_payment" ("collection_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_delivery_payment_cart_id_unique" ON "delivery_payment" ("cart_id") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "delivery_setting" ("id" text not null, "scope" text not null, "data" jsonb not null, "updated_by" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "delivery_setting_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_delivery_setting_deleted_at" ON "delivery_setting" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_delivery_setting_scope_unique" ON "delivery_setting" ("scope") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "delivery_hold" cascade;`);

    this.addSql(`drop table if exists "delivery_notice" cascade;`);

    this.addSql(`drop table if exists "delivery_payment" cascade;`);

    this.addSql(`drop table if exists "delivery_setting" cascade;`);
  }

}
