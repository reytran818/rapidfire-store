import { Migration } from "@medusajs/framework/mikro-orm/migrations";

// Durable "links need repair" marker (review shipping-accounts-4 findings 1 and 2): set when a row is written,
// cleared once the order and customer module links match the rows.
export class Migration20261203200000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "shipping_assignment" add column if not exists "links_pending_at" timestamptz null;`);

    this.addSql(`alter table if exists "shipping_reassignment" add column if not exists "links_pending_at" timestamptz null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "shipping_assignment" drop column if exists "links_pending_at";`);

    this.addSql(`alter table if exists "shipping_reassignment" drop column if exists "links_pending_at";`);
  }

}
