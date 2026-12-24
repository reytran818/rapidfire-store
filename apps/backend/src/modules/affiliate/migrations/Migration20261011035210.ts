import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261011035210 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "affiliate_payout" add column if not exists "clawback_netted" numeric not null default 0, add column if not exists "raw_clawback_netted" jsonb not null default '{"value":"0","precision":20}';`);

    this.addSql(`alter table if exists "affiliate_referral" add column if not exists "clawback_settled_amount" numeric not null default 0, add column if not exists "raw_clawback_settled_amount" jsonb not null default '{"value":"0","precision":20}';`);

    this.addSql(`alter table if exists "affiliate_setting" alter column "program_enabled" type boolean using ("program_enabled"::boolean);`);
    this.addSql(`alter table if exists "affiliate_setting" alter column "program_enabled" set default false;`);
    this.addSql(`alter table if exists "affiliate_setting" alter column "accept_applications" type boolean using ("accept_applications"::boolean);`);
    this.addSql(`alter table if exists "affiliate_setting" alter column "accept_applications" set default false;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "affiliate_payout" drop column if exists "clawback_netted", drop column if exists "raw_clawback_netted";`);

    this.addSql(`alter table if exists "affiliate_referral" drop column if exists "clawback_settled_amount", drop column if exists "raw_clawback_settled_amount";`);

    this.addSql(`alter table if exists "affiliate_setting" alter column "program_enabled" type boolean using ("program_enabled"::boolean);`);
    this.addSql(`alter table if exists "affiliate_setting" alter column "program_enabled" set default true;`);
    this.addSql(`alter table if exists "affiliate_setting" alter column "accept_applications" type boolean using ("accept_applications"::boolean);`);
    this.addSql(`alter table if exists "affiliate_setting" alter column "accept_applications" set default true;`);
  }

}
