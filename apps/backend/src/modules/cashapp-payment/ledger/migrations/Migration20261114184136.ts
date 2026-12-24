import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261114184136 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`alter table if exists "cashapp_payment" add column if not exists "checkout_admission" jsonb null;`)
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "cashapp_payment" drop column if exists "checkout_admission";`)
  }
}
