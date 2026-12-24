import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010211618 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "search_demand" add column if not exists "source_hashes" text[] not null default '{}';`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "search_demand" drop column if exists "source_hashes";`);
  }

}
