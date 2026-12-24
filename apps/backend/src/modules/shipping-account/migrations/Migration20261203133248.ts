import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261203133248 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "shipping_assignment" add column if not exists "match_key_id" text null;`);

    this.addSql(`alter table if exists "shipping_reassignment" add column if not exists "match_key_id" text null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "shipping_assignment" drop column if exists "match_key_id";`);

    this.addSql(`alter table if exists "shipping_reassignment" drop column if exists "match_key_id";`);
  }

}
