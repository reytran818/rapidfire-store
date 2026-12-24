import { Migration } from "@medusajs/framework/mikro-orm/migrations";

// Back-in-stock requests (stock_alert), the stock-alert and reorder switches on the preference row, and the reorder
// reminder switch on the lifecycle settings (default off).
export class Migration20261017090000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "stock_alert" ("id" text not null, "email" text not null, "customer_id" text null, "product_id" text not null, "variant_id" text not null, "status" text check ("status" in ('pending', 'active', 'sent', 'cancelled', 'expired')) not null default 'pending', "requested_at" timestamptz not null, "confirmed_at" timestamptz null, "expires_at" timestamptz null, "notified_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "stock_alert_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_stock_alert_deleted_at" ON "stock_alert" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_stock_alert_email_variant_unique" ON "stock_alert" ("email", "variant_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_stock_alert_status_expires_at" ON "stock_alert" ("status", "expires_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_stock_alert_product_id_status" ON "stock_alert" ("product_id", "status") WHERE deleted_at IS NULL;`);

    this.addSql(`alter table if exists "email_preference" add column if not exists "stock_alerts" boolean not null default true;`);
    this.addSql(`alter table if exists "email_preference" add column if not exists "reorder_reminders" boolean not null default true;`);

    this.addSql(`alter table if exists "email_lifecycle_setting" add column if not exists "reorder_reminders_enabled" boolean not null default false;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "email_lifecycle_setting" drop column if exists "reorder_reminders_enabled";`);
    this.addSql(`alter table if exists "email_preference" drop column if exists "reorder_reminders";`);
    this.addSql(`alter table if exists "email_preference" drop column if exists "stock_alerts";`);
    this.addSql(`drop table if exists "stock_alert" cascade;`);
  }

}
