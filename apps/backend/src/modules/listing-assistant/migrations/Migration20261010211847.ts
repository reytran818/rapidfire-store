import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010211847 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "listing_generation" add column if not exists "idempotency_key" text null;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_listing_generation_created_by_idempotency_key" ON "listing_generation" ("created_by", "idempotency_key") WHERE deleted_at IS NULL;`);

    this.addSql(`alter table if exists "listing_generation" drop constraint if exists "listing_generation_kind_check";`);

    this.addSql(`alter table if exists "listing_generation" add constraint "listing_generation_kind_check" check("kind" in ('draft', 'group', 'group_run'));`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "listing_generation" drop constraint if exists "listing_generation_kind_check";`);

    this.addSql(`alter table if exists "listing_generation" add constraint "listing_generation_kind_check" check("kind" in ('draft', 'group'));`);

    this.addSql(`drop index if exists "IDX_listing_generation_created_by_idempotency_key";`);
    this.addSql(`alter table if exists "listing_generation" drop column if exists "idempotency_key";`);
  }

}
