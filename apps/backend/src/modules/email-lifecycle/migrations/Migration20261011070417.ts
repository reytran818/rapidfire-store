import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261011070417 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "abandoned_cart" add column if not exists "restored_cart_id" text null;`);

    this.addSql(`alter table if exists "email_lifecycle_setting" alter column "abandoned_require_opt_in" type boolean using ("abandoned_require_opt_in"::boolean);`);
    this.addSql(`alter table if exists "email_lifecycle_setting" alter column "abandoned_require_opt_in" set default true;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "abandoned_cart" drop column if exists "restored_cart_id";`);

    this.addSql(`alter table if exists "email_lifecycle_setting" alter column "abandoned_require_opt_in" type boolean using ("abandoned_require_opt_in"::boolean);`);
    this.addSql(`alter table if exists "email_lifecycle_setting" alter column "abandoned_require_opt_in" set default false;`);
  }

}
