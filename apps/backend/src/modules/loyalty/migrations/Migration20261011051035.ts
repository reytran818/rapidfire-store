import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261011051035 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "loyalty_earning" add column if not exists "target_cents" integer not null default 0;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "loyalty_earning" drop column if exists "target_cents";`);
  }

}
