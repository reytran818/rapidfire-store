import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261011031430 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "visitor_event" drop constraint if exists "visitor_event_order_id_unique";`);
    this.addSql(`alter table if exists "visitor_event" drop constraint if exists "visitor_event_visitor_id_event_key_unique";`);
    this.addSql(`alter table if exists "visitor_daily_stat" drop constraint if exists "visitor_daily_stat_day_unique";`);
    this.addSql(`create table if not exists "visitor" ("id" text not null, "first_seen_at" timestamptz not null, "last_seen_at" timestamptz not null, "session_count" integer not null default 0, "first_utm_source" text null, "first_utm_medium" text null, "first_utm_campaign" text null, "first_utm_term" text null, "first_utm_content" text null, "first_referrer" text null, "first_landing_path" text null, "last_utm_source" text null, "last_utm_medium" text null, "last_utm_campaign" text null, "last_utm_term" text null, "last_utm_content" text null, "last_referrer" text null, "last_landing_path" text null, "device_type" text null, "browser" text null, "os" text null, "fingerprint_id" text null, "ip_hash" text null, "ua_hash" text null, "country" text null, "region" text null, "city" text null, "customer_id" text null, "linked_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "visitor_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_deleted_at" ON "visitor" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_last_seen_at" ON "visitor" ("last_seen_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_first_seen_at" ON "visitor" ("first_seen_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_customer_id" ON "visitor" ("customer_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_fingerprint_id" ON "visitor" ("fingerprint_id") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "visitor_daily_stat" ("id" text not null, "day" text not null, "visitors" integer not null default 0, "sessions" integer not null default 0, "new_visitors" integer not null default 0, "returning_visitors" integer not null default 0, "page_views" integer not null default 0, "product_viewers" integer not null default 0, "cart_adders" integer not null default 0, "checkout_starters" integer not null default 0, "purchasers" integer not null default 0, "purchases" integer not null default 0, "revenue" real not null default 0, "breakdown" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "visitor_daily_stat_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_daily_stat_deleted_at" ON "visitor_daily_stat" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_visitor_daily_stat_day_unique" ON "visitor_daily_stat" ("day") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "visitor_event" ("id" text not null, "visitor_id" text not null, "session_id" text null, "event_key" text null, "type" text check ("type" in ('page_view', 'product_view', 'search', 'add_to_cart', 'begin_checkout', 'purchase', 'login', 'signup')) not null, "path" text null, "occurred_at" timestamptz not null, "landing" boolean not null default false, "utm_source" text null, "utm_medium" text null, "utm_campaign" text null, "referrer_host" text null, "product_id" text null, "variant_id" text null, "order_id" text null, "quantity" integer null, "value" real null, "currency_code" text null, "detail" text null, "ip_hash" text null, "ua_hash" text null, "country" text null, "region" text null, "city" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "visitor_event_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_event_deleted_at" ON "visitor_event" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_event_visitor_id_occurred_at" ON "visitor_event" ("visitor_id", "occurred_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_event_occurred_at" ON "visitor_event" ("occurred_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_event_type_occurred_at" ON "visitor_event" ("type", "occurred_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_event_session_id" ON "visitor_event" ("session_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_event_product_id" ON "visitor_event" ("product_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_visitor_event_visitor_id_event_key_unique" ON "visitor_event" ("visitor_id", "event_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_visitor_event_order_id_unique" ON "visitor_event" ("order_id") WHERE type = 'purchase' AND deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "visitor" cascade;`);

    this.addSql(`drop table if exists "visitor_daily_stat" cascade;`);

    this.addSql(`drop table if exists "visitor_event" cascade;`);
  }

}
