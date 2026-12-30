import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261230024500 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "cart_tip" ("key" text not null, "enabled" boolean not null default true, "max_price_cents" integer not null default 2500, "excluded_product_handles" jsonb not null default '[]', "excluded_category_handles" jsonb not null default '[]', "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "cart_tip_pkey" primary key ("key"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_cart_tip_deleted_at" ON "cart_tip" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "cart_tip" cascade;`);
  }

}
