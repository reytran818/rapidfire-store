import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010143803 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "strain_profile" drop constraint if exists "strain_profile_legacy_id_unique";`);
    this.addSql(`create table if not exists "strain_profile" ("id" text not null, "strain_type" text null, "lineage" text null, "tier" text null, "base" text null, "subcategory" text null, "thc_percentage" real null, "cbd_percentage" real null, "potency_level" text check ("potency_level" in ('mild', 'medium', 'high')) null, "potency_profile" text null, "consumption" text null, "effects" text[] not null default '{}', "terpenes" text[] not null default '{}', "flavor_notes" text[] not null default '{}', "brands" text[] not null default '{}', "brand_collaborators" text[] not null default '{}', "rating" real null, "nose_rating" real null, "limited" boolean not null default false, "featured" boolean not null default false, "on_sale" boolean not null default false, "eligible_for_rewards" boolean not null default false, "eligible_for_deals" boolean not null default false, "is_vip_exclusive" boolean not null default false, "batch_id" text null, "legacy_id" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "strain_profile_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_strain_profile_legacy_id_unique" ON "strain_profile" ("legacy_id") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_strain_profile_deleted_at" ON "strain_profile" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "strain_profile" cascade;`);
  }

}
