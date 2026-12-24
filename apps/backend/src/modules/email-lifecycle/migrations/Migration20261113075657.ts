import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261113075657 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table if exists "email_lifecycle_setting" add column if not exists "recovery_reconcile_failed" boolean not null default false, add column if not exists "recovery_checked_at" timestamptz null;`)
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "email_lifecycle_setting" drop column if exists "recovery_reconcile_failed", drop column if exists "recovery_checked_at";`)
  }
}
