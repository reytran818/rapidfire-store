import { Migration } from "@medusajs/framework/mikro-orm/migrations"

// Records every admin account that exists RIGHT NOW as `legacy_full` (full access, what they had before the role gate
// shipped). An account created later, for example by accepting an invite, gets no row and is read-only until the owner
// assigns a role (src/lib/staff/roles.ts). Hand-written data migration, runs once; skips users that already have a row.
export class Migration20261011070000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`do $$
begin
  if to_regclass('public."user"') is not null then
    insert into "staff_role_assignment" ("id", "user_id", "role", "assigned_by", "created_at", "updated_at")
    select 'stfrole_legacy' || md5(u."id"), u."id", 'legacy_full', 'migration', now(), now()
    from "user" u
    where u."deleted_at" is null
      and not exists (select 1 from "staff_role_assignment" r where r."user_id" = u."id" and r."deleted_at" is null);
  end if;
end
$$;`)
  }

  override async down(): Promise<void> {
    this.addSql(`delete from "staff_role_assignment" where "role" = 'legacy_full' and "assigned_by" = 'migration';`)
  }
}
