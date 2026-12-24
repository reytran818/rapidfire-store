import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010182200 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "crypto_quote_slot" drop constraint if exists "crypto_quote_slot_chain_token_address_amount_unique";`);
    this.addSql(`create table if not exists "crypto_quote_slot" ("id" text not null, "chain" text not null, "token" text not null, "address" text not null, "amount" text not null, "dust" text not null, "usd_cents" text not null, "price_usd" text null, "payment_session_id" text not null, "payment_collection_id" text null, "quoted_at" timestamptz not null, "expires_at" timestamptz not null, "hold_until" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "crypto_quote_slot_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_crypto_quote_slot_deleted_at" ON "crypto_quote_slot" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_crypto_quote_slot_chain_token_address_amount_unique" ON "crypto_quote_slot" ("chain", "token", "address", "amount") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_crypto_quote_slot_chain_token_address_hold_until" ON "crypto_quote_slot" ("chain", "token", "address", "hold_until") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_crypto_quote_slot_payment_collection_id" ON "crypto_quote_slot" ("payment_collection_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_crypto_quote_slot_payment_session_id" ON "crypto_quote_slot" ("payment_session_id") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "crypto_quote_slot" cascade;`);
  }

}
