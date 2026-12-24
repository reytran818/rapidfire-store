import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261017120100 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "deals_setting" add column if not exists "deal_max_saving_percent" real not null default 40;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "deals_setting" drop column if exists "deal_max_saving_percent";`);
  }

}
