import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261015113619 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "listing_generation" drop constraint if exists "listing_generation_kind_check";`)

    this.addSql(`alter table if exists "listing_generation" add constraint "listing_generation_kind_check" check("kind" in ('draft', 'group', 'group_run', 'feelings'));`)
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "listing_generation" drop constraint if exists "listing_generation_kind_check";`)

    this.addSql(`alter table if exists "listing_generation" add constraint "listing_generation_kind_check" check("kind" in ('draft', 'group', 'group_run'));`)
  }

}
