import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010170925 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "crypto_used_tx" drop constraint if exists "crypto_used_tx_chain_tx_hash_unique";`);
    this.addSql(`create table if not exists "crypto_used_tx" ("id" text not null, "chain" text not null, "tx_hash" text not null, "payment_session_id" text not null, "token" text not null, "address" text not null, "expected_amount" text not null, "received_amount" text null, "status" text check ("status" in ('pending', 'confirmed')) not null default 'pending', "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "crypto_used_tx_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_crypto_used_tx_deleted_at" ON "crypto_used_tx" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_crypto_used_tx_chain_tx_hash_unique" ON "crypto_used_tx" ("chain", "tx_hash") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_crypto_used_tx_payment_session_id" ON "crypto_used_tx" ("payment_session_id") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "crypto_used_tx" cascade;`);
  }

}
