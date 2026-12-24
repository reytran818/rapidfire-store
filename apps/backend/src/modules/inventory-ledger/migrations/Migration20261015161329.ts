import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261015161329 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "inventory_movement" add column if not exists "metadata" jsonb null;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "inventory_movement" drop column if exists "metadata";`);
  }

}
