import { Migration } from "@medusajs/framework/mikro-orm/migrations"

// The earlier migrations predate the rewards models. This repair follows them, preserving original balances and ledger rows.
export class Migration20261011143000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table "loyalty_account" add column if not exists "clawback_cents" integer not null default 0;`)
    this.addSql(`alter table "loyalty_ledger_entry" add column if not exists "delta_clawback_cents" integer not null default 0;`)
    this.addSql(`alter table "loyalty_ledger_entry" add column if not exists "idempotency_key" text null;`)
    this.addSql(`create unique index if not exists "IDX_loyalty_ledger_entry_idempotency_key_unique" on "loyalty_ledger_entry" ("idempotency_key") where idempotency_key is not null and deleted_at is null;`)

    this.addSql(`create table if not exists "loyalty_earning" (
      "id" text primary key, "account_id" text not null, "customer_id" text not null, "order_id" text not null,
      "order_display_id" text null, "basis_cents" integer not null, "rate_percent" real not null,
      "earned_cents" integer not null, "target_cents" integer not null default 0, "applied_cents" integer not null default 0,
      "seq" integer not null default 0, "status" text not null default 'pending' check (status in ('pending', 'available', 'reversed')),
      "paid_at" timestamptz null, "release_at" timestamptz null,
      "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null
    );`)
    this.addSql(`alter table "loyalty_earning" add column if not exists "target_cents" integer not null default 0;`)
    this.addSql(`create unique index if not exists "IDX_loyalty_earning_order_id_unique" on "loyalty_earning" ("order_id") where deleted_at is null;`)
    this.addSql(`create index if not exists "IDX_loyalty_earning_account_id_status" on "loyalty_earning" ("account_id", "status") where deleted_at is null;`)

    this.addSql(`create table if not exists "loyalty_hold" (
      "id" text primary key, "account_id" text not null, "customer_id" text not null, "cart_id" text not null,
      "amount_cents" integer not null, "status" text not null default 'active' check (status in ('active', 'consumed', 'released')),
      "order_id" text null, "credit_line_id" text null,
      "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null
    );`)
    this.addSql(`create unique index if not exists "IDX_loyalty_hold_active_cart_unique" on "loyalty_hold" ("cart_id") where status = 'active' and deleted_at is null;`)
    this.addSql(`create index if not exists "IDX_loyalty_hold_account_id_status" on "loyalty_hold" ("account_id", "status") where deleted_at is null;`)
    this.addSql(`create index if not exists "IDX_loyalty_hold_order_id" on "loyalty_hold" ("order_id") where order_id is not null and deleted_at is null;`)

    this.addSql(`create table if not exists "loyalty_setting" (
      "key" text primary key, "program_enabled" boolean not null default false, "program_enabled_since" timestamptz null,
      "earn_tiers" jsonb null, "earn_multiplier_percent" integer not null default 100, "hold_days" integer not null default 0,
      "min_redeem_order_cents" integer not null default 5000, "max_redeem_percent" integer not null default 100,
      "min_cash_due_cents" integer not null default 100,
      "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null
    );`)
    for (const table of ["loyalty_earning", "loyalty_hold", "loyalty_setting"]) {
      this.addSql(`create index if not exists "IDX_${table}_deleted_at" on "${table}" ("deleted_at") where deleted_at is null;`)
    }
  }

  // Preserve financial history on rollback. Earlier application versions can ignore the added objects.
  override async down(): Promise<void> {}
}
