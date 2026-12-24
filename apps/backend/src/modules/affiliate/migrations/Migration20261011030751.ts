import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261011030751 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "affiliate_referral" drop constraint if exists "affiliate_referral_order_id_unique";`);
    this.addSql(`alter table if exists "affiliate_ledger_entry" drop constraint if exists "affiliate_ledger_entry_idempotency_key_unique";`);
    this.addSql(`alter table if exists "affiliate_code" drop constraint if exists "affiliate_code_code_key_unique";`);
    this.addSql(`alter table if exists "affiliate_click_day" drop constraint if exists "affiliate_click_day_code_id_day_unique";`);
    this.addSql(`alter table if exists "affiliate_cart_attribution" drop constraint if exists "affiliate_cart_attribution_cart_id_unique";`);
    this.addSql(`alter table if exists "affiliate" drop constraint if exists "affiliate_customer_id_unique";`);
    this.addSql(`create table if not exists "affiliate" ("id" text not null, "name" text not null, "email" text not null, "customer_id" text null, "status" text check ("status" in ('pending', 'active', 'paused', 'rejected')) not null default 'pending', "commission_rate_percent" real null, "payout_method" text null, "payout_details" text null, "notes" text null, "source" text check ("source" in ('staff', 'application')) not null default 'staff', "terms_accepted_at" timestamptz null, "applicant_website" text null, "applicant_message" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "affiliate_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_deleted_at" ON "affiliate" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_affiliate_customer_id_unique" ON "affiliate" ("customer_id") WHERE customer_id IS NOT NULL AND deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_status" ON "affiliate" ("status") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "affiliate_cart_attribution" ("id" text not null, "cart_id" text not null, "code_id" text not null, "code_key" text not null, "source" text check ("source" in ('link', 'checkout')) not null default 'link', "first_seen_at" timestamptz not null, "last_seen_at" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "affiliate_cart_attribution_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_cart_attribution_deleted_at" ON "affiliate_cart_attribution" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_affiliate_cart_attribution_cart_id_unique" ON "affiliate_cart_attribution" ("cart_id") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "affiliate_click_day" ("id" text not null, "code_id" text not null, "affiliate_id" text not null, "day" text not null, "count" integer not null default 0, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "affiliate_click_day_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_click_day_deleted_at" ON "affiliate_click_day" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_affiliate_click_day_code_id_day_unique" ON "affiliate_click_day" ("code_id", "day") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_click_day_affiliate_id" ON "affiliate_click_day" ("affiliate_id") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "affiliate_code" ("id" text not null, "affiliate_id" text not null, "code" text not null, "code_key" text not null, "active" boolean not null default true, "promotion_code" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "affiliate_code_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_code_deleted_at" ON "affiliate_code" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_affiliate_code_code_key_unique" ON "affiliate_code" ("code_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_code_affiliate_id" ON "affiliate_code" ("affiliate_id") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "affiliate_ledger_entry" ("id" text not null, "affiliate_id" text not null, "referral_id" text null, "payout_id" text null, "kind" text check ("kind" in ('accrual', 'adjustment', 'payout')) not null, "amount" numeric not null, "currency_code" text not null, "reason" text null, "created_by" text null, "idempotency_key" text not null, "raw_amount" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "affiliate_ledger_entry_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_ledger_entry_deleted_at" ON "affiliate_ledger_entry" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_affiliate_ledger_entry_idempotency_key_unique" ON "affiliate_ledger_entry" ("idempotency_key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_ledger_entry_affiliate_id_created_at" ON "affiliate_ledger_entry" ("affiliate_id", "created_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_ledger_entry_referral_id" ON "affiliate_ledger_entry" ("referral_id") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "affiliate_payout" ("id" text not null, "affiliate_id" text not null, "amount" numeric not null, "currency_code" text not null, "method" text not null, "reference" text null, "paid_on" timestamptz not null, "note" text null, "created_by" text null, "referral_count" integer not null default 0, "raw_amount" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "affiliate_payout_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_payout_deleted_at" ON "affiliate_payout" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_payout_affiliate_id_paid_on" ON "affiliate_payout" ("affiliate_id", "paid_on") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "affiliate_referral" ("id" text not null, "affiliate_id" text not null, "code_id" text not null, "code_key" text not null, "order_id" text not null, "cart_id" text null, "order_display_id" text null, "currency_code" text not null, "status" text check ("status" in ('pending', 'approved', 'paid', 'reversed', 'rejected')) not null default 'pending', "reason" text null, "basis_amount" numeric not null, "rate_percent" real not null, "accrued_amount" numeric not null, "commission_amount" numeric not null, "refunded_ratio" real not null default 0, "paid_at" timestamptz null, "eligible_at" timestamptz null, "approved_at" timestamptz null, "payout_id" text null, "paid_out_amount" numeric null, "ordered_at" timestamptz not null, "raw_basis_amount" jsonb not null, "raw_accrued_amount" jsonb not null, "raw_commission_amount" jsonb not null, "raw_paid_out_amount" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "affiliate_referral_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_referral_deleted_at" ON "affiliate_referral" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_affiliate_referral_order_id_unique" ON "affiliate_referral" ("order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_referral_affiliate_id_status" ON "affiliate_referral" ("affiliate_id", "status") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_referral_status" ON "affiliate_referral" ("status") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_referral_payout_id" ON "affiliate_referral" ("payout_id") WHERE deleted_at IS NULL;`);

    this.addSql(`create table if not exists "affiliate_setting" ("key" text not null, "program_enabled" boolean not null default true, "default_rate_percent" real not null default 10, "attribution_window_days" integer not null default 30, "hold_days" integer not null default 30, "allow_checkout_code" boolean not null default true, "accept_applications" boolean not null default true, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "affiliate_setting_pkey" primary key ("key"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_affiliate_setting_deleted_at" ON "affiliate_setting" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "affiliate" cascade;`);

    this.addSql(`drop table if exists "affiliate_cart_attribution" cascade;`);

    this.addSql(`drop table if exists "affiliate_click_day" cascade;`);

    this.addSql(`drop table if exists "affiliate_code" cascade;`);

    this.addSql(`drop table if exists "affiliate_ledger_entry" cascade;`);

    this.addSql(`drop table if exists "affiliate_payout" cascade;`);

    this.addSql(`drop table if exists "affiliate_referral" cascade;`);

    this.addSql(`drop table if exists "affiliate_setting" cascade;`);
  }

}
