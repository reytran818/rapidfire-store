import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261018182522 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table if exists "email_lifecycle_setting" add column if not exists "recovery_scan_cursor" text null, add column if not exists "recovery_scan_upper_id" text null;`)
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "email_lifecycle_setting" drop column if exists "recovery_scan_cursor", drop column if exists "recovery_scan_upper_id";`)
  }
}
