import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261017120000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "email_lifecycle_setting" add column if not exists "campaigns_enabled" boolean not null default false;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "email_lifecycle_setting" drop column if exists "campaigns_enabled";`);
  }

}
