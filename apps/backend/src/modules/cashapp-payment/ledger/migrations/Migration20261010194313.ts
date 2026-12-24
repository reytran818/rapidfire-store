import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010194313 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "cashapp_payment" add column if not exists "report_grace_denied" boolean not null default false, add column if not exists "buyer_email_digest" text null, add column if not exists "customer_id" text null, add column if not exists "client_ip_digest" text null;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cashapp_payment_buyer_email_digest_status" ON "cashapp_payment" ("buyer_email_digest", "status") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cashapp_payment_customer_id_status" ON "cashapp_payment" ("customer_id", "status") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cashapp_payment_client_ip_digest_status" ON "cashapp_payment" ("client_ip_digest", "status") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_cashapp_payment_buyer_email_digest_status";`);
    this.addSql(`drop index if exists "IDX_cashapp_payment_customer_id_status";`);
    this.addSql(`drop index if exists "IDX_cashapp_payment_client_ip_digest_status";`);
    this.addSql(`alter table if exists "cashapp_payment" drop column if exists "report_grace_denied", drop column if exists "buyer_email_digest", drop column if exists "customer_id", drop column if exists "client_ip_digest";`);
  }

}
