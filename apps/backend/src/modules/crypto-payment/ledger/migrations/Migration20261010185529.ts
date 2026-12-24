import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010185529 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "crypto_session_state" drop constraint if exists "crypto_session_state_payment_session_id_unique";`);
    this.addSql(`create table if not exists "crypto_session_state" ("id" text not null, "payment_session_id" text not null, "payment_collection_id" text null, "cart_id" text null, "chain" text null, "tx_hash" text null, "amount" text null, "status" text check ("status" in ('idle', 'awaiting', 'confirming', 'verified', 'completed', 'flagged', 'closed', 'orphaned')) not null default 'idle', "submitted_hashes" jsonb null, "first_submitted_at" timestamptz null, "verified_at" timestamptz null, "completion_attempts" integer not null default 0, "last_error" text null, "flagged_at" timestamptz null, "orphaned_at" timestamptz null, "orphan" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "crypto_session_state_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_crypto_session_state_deleted_at" ON "crypto_session_state" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_crypto_session_state_payment_session_id_unique" ON "crypto_session_state" ("payment_session_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_crypto_session_state_status_first_submitted_at" ON "crypto_session_state" ("status", "first_submitted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_crypto_session_state_payment_collection_id" ON "crypto_session_state" ("payment_collection_id") WHERE deleted_at IS NULL;`);

    this.addSql(`alter table if exists "crypto_quote_slot" add column if not exists "not_after" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "crypto_session_state" cascade;`);

    this.addSql(`alter table if exists "crypto_quote_slot" drop column if exists "not_after";`);
  }

}
