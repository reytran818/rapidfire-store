import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010190223 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "cashapp_payment" drop constraint if exists "cashapp_payment_cashapp_txn_id_unique";`);
    this.addSql(`alter table if exists "cashapp_payment" drop constraint if exists "cashapp_payment_reference_unique";`);
    this.addSql(`create table if not exists "cashapp_payment" ("id" text not null, "reference" text not null, "payment_collection_id" text null, "payment_session_id" text null, "payment_id" text null, "order_id" text null, "cashtag" text not null, "amount_cents" integer not null, "currency_code" text not null, "status" text check ("status" in ('pending', 'placed', 'captured', 'canceled')) not null default 'pending', "expires_at" timestamptz not null, "placed_at" timestamptz null, "customer_reported_name" text null, "customer_reported_at" timestamptz null, "customer_report_count" integer not null default 0, "captured_at" timestamptz null, "captured_by" text null, "capture_id" text null, "cashapp_txn_id" text null, "staff_note" text null, "canceled_at" timestamptz null, "canceled_by" text null, "cancel_reason" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "cashapp_payment_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cashapp_payment_deleted_at" ON "cashapp_payment" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_cashapp_payment_reference_unique" ON "cashapp_payment" ("reference") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cashapp_payment_payment_collection_id" ON "cashapp_payment" ("payment_collection_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cashapp_payment_payment_session_id" ON "cashapp_payment" ("payment_session_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cashapp_payment_order_id" ON "cashapp_payment" ("order_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_cashapp_payment_cashapp_txn_id_unique" ON "cashapp_payment" ("cashapp_txn_id") WHERE cashapp_txn_id IS NOT NULL AND deleted_at IS NULL;`);

    this.addSql(`create table if not exists "cashapp_payment_event" ("id" text not null, "cashapp_payment_id" text not null, "action" text not null, "actor_type" text not null, "actor_id" text null, "details" jsonb null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "cashapp_payment_event_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cashapp_payment_event_deleted_at" ON "cashapp_payment_event" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cashapp_payment_event_cashapp_payment_id" ON "cashapp_payment_event" ("cashapp_payment_id") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "cashapp_payment" cascade;`);

    this.addSql(`drop table if exists "cashapp_payment_event" cascade;`);
  }

}
