import { Migration } from "@medusajs/framework/mikro-orm/migrations";

// Event pipeline (2026-12-03): more event types, typed parameters, the raw IP (owner decision), device location
// points, the ipinfo lookup cache keyed by IPv4 or IPv6 /64, its lookup budget and plan health. Additive: every new column is nullable and no existing row changes.
const OLD_TYPES = `'page_view', 'product_view', 'search', 'add_to_cart', 'begin_checkout', 'purchase', 'login', 'signup'`;
const NEW_TYPES = [
  "page_view", "view_item_list", "select_item", "product_view", "search", "add_to_cart", "remove_from_cart", "view_cart",
  "begin_checkout", "add_shipping_info", "add_payment_info", "purchase", "view_promotion", "select_promotion", "lead", "contact",
  "age_gate", "address_set", "product_sheet_open", "size_pick", "filter_used", "sort_used", "cart_open", "quantity_change",
  "promo_code", "checkout_step", "payment_method", "order_error", "share", "recent_search", "tab_bar", "scroll_depth",
  "login", "signup", "device_location",
].map((t) => `'${t}'`).join(", ");

export class Migration20261203120000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "visitor_event" drop constraint if exists "visitor_event_type_check";`);
    this.addSql(`alter table if exists "visitor_event" add constraint "visitor_event_type_check" check ("type" in (${NEW_TYPES}));`);
    this.addSql(`alter table if exists "visitor_event" add column if not exists "params" jsonb null, add column if not exists "ip" text null, add column if not exists "ip_key" text null, add column if not exists "latitude" real null, add column if not exists "longitude" real null, add column if not exists "accuracy_m" real null;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_visitor_event_ip_key" ON "visitor_event" ("ip_key") WHERE deleted_at IS NULL;`);
    this.addSql(`alter table if exists "visitor" add column if not exists "ip" text null, add column if not exists "ip_key" text null;`);

    this.addSql(`create table if not exists "ip_info" ("id" text not null, "ip_key" text not null, "status" text not null default 'pending', "attempts" integer not null default 0, "next_attempt_at" timestamptz null, "claimed_at" timestamptz null, "fetched_at" timestamptz null, "last_seen_at" timestamptz null, "city" text null, "region" text null, "country" text null, "postal" text null, "latitude" real null, "longitude" real null, "timezone" text null, "asn" text null, "as_name" text null, "as_domain" text null, "as_type" text null, "company_name" text null, "company_domain" text null, "company_type" text null, "carrier_name" text null, "carrier_mcc" text null, "carrier_mnc" text null, "is_vpn" boolean null, "is_proxy" boolean null, "is_tor" boolean null, "is_relay" boolean null, "is_hosting" boolean null, "privacy_service" text null, "is_anycast" boolean null, "is_mobile" boolean null, "groups" text null, "partial" boolean not null default false, "error" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "ip_info_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_ip_info_deleted_at" ON "ip_info" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_ip_info_ip_key_unique" ON "ip_info" ("ip_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_ip_info_status_next_attempt_at" ON "ip_info" ("status", "next_attempt_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_ip_info_country_region_city" ON "ip_info" ("country", "region", "city") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "ip_lookup_usage" ("id" text not null, "minute" timestamptz not null, "lookups" integer not null default 0, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "ip_lookup_usage_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_ip_lookup_usage_deleted_at" ON "ip_lookup_usage" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_ip_lookup_usage_minute" ON "ip_lookup_usage" ("minute") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "ip_lookup_health" ("id" text not null, "token_fingerprint" text null, "plan" jsonb null, "last_success_at" timestamptz null, "last_failure_at" timestamptz null, "last_failure_kind" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "ip_lookup_health_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_ip_lookup_health_deleted_at" ON "ip_lookup_health" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "ip_lookup_health" cascade;`);
    this.addSql(`drop table if exists "ip_lookup_usage" cascade;`);
    this.addSql(`drop table if exists "ip_info" cascade;`);
    this.addSql(`alter table if exists "visitor" drop column if exists "ip", drop column if exists "ip_key";`);
    this.addSql(`drop index if exists "IDX_visitor_event_ip_key";`);
    this.addSql(`alter table if exists "visitor_event" drop column if exists "params", drop column if exists "ip", drop column if exists "ip_key", drop column if exists "latitude", drop column if exists "longitude", drop column if exists "accuracy_m";`);
    // Rows of the new types cannot satisfy the old constraint, so they go first.
    this.addSql(`delete from "visitor_event" where "type" not in (${OLD_TYPES});`);
    this.addSql(`alter table if exists "visitor_event" drop constraint if exists "visitor_event_type_check";`);
    this.addSql(`alter table if exists "visitor_event" add constraint "visitor_event_type_check" check ("type" in (${OLD_TYPES}));`);
  }

}
