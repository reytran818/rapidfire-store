import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261016034936 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "delivery_payment" add column if not exists "needs_attention" boolean not null default false`,
    )
    // Use the first delivery installation, not this repair's deployment time.
    // Missing migration history deliberately leaves compatibility unavailable.
    this.addSql(`insert into "delivery_setting" ("id", "scope", "data")
      values ('delset_installation', 'installation', jsonb_build_object('installed_at',
        (select min("executed_at") from "mikro_orm_migrations" where "name" like 'Migration20261016001613%')))
      on conflict do nothing`)
  }

  override async down(): Promise<void> {
    this.addSql(`delete from "delivery_setting" where "scope" = 'installation'`)
    this.addSql(
      `alter table if exists "delivery_payment" drop column if exists "needs_attention"`,
    )
  }
}
