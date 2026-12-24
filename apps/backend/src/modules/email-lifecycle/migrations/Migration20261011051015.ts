import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261011051015 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "email_suppression" drop constraint if exists "email_suppression_email_unique";`);
    this.addSql(`alter table if exists "email_preference" drop constraint if exists "email_preference_email_unique";`);
    this.addSql(`alter table if exists "abandoned_cart" drop constraint if exists "abandoned_cart_cart_id_unique";`);
    this.addSql(`create table if not exists "abandoned_cart" ("id" text not null, "cart_id" text not null, "email" text not null, "customer_id" text null, "currency_code" text null, "item_count" integer not null default 0, "value_cents" integer not null default 0, "status" text check ("status" in ('active', 'recovered', 'stopped')) not null default 'active', "stop_reason" text null, "reminders_sent" integer not null default 0, "send_failures" integer not null default 0, "first_reminder_at" timestamptz null, "last_reminder_at" timestamptz null, "recovered_at" timestamptz null, "recovered_order_id" text null, "recovered_value_cents" integer null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "abandoned_cart_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_abandoned_cart_deleted_at" ON "abandoned_cart" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_abandoned_cart_cart_id_unique" ON "abandoned_cart" ("cart_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_abandoned_cart_status" ON "abandoned_cart" ("status") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "email_lifecycle_setting" ("key" text not null, "abandoned_enabled" boolean not null default false, "abandoned_enabled_at" timestamptz null, "abandoned_first_delay_hours" integer not null default 24, "abandoned_second_delay_hours" integer not null default 72, "abandoned_require_opt_in" boolean not null default false, "welcome_enabled" boolean not null default true, "welcome_coupon_code" text null, "cashapp_reminder_enabled" boolean not null default true, "cashapp_reminder_hours_before" integer not null default 24, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "email_lifecycle_setting_pkey" primary key ("key"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_email_lifecycle_setting_deleted_at" ON "email_lifecycle_setting" ("deleted_at") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "email_preference" ("id" text not null, "email" text not null, "customer_id" text null, "marketing" text check ("marketing" in ('none', 'pending', 'confirmed')) not null default 'none', "marketing_requested_at" timestamptz null, "marketing_confirmed_at" timestamptz null, "cart_reminders" boolean not null default true, "source" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "email_preference_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_email_preference_deleted_at" ON "email_preference" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_email_preference_email_unique" ON "email_preference" ("email") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_email_preference_customer_id" ON "email_preference" ("customer_id") WHERE customer_id IS NOT NULL AND deleted_at IS NULL;`);

    this.addSql(`create table if not exists "email_suppression" ("id" text not null, "email" text not null, "reason" text check ("reason" in ('unsubscribed', 'bounce', 'complaint', 'manual')) not null default 'unsubscribed', "source" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "email_suppression_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_email_suppression_deleted_at" ON "email_suppression" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_email_suppression_email_unique" ON "email_suppression" ("email") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "abandoned_cart" cascade;`);

    this.addSql(`drop table if exists "email_lifecycle_setting" cascade;`);

    this.addSql(`drop table if exists "email_preference" cascade;`);

    this.addSql(`drop table if exists "email_suppression" cascade;`);
  }

}
