import { Migration } from "@medusajs/framework/mikro-orm/migrations"

// Direct module calls can lack an admitted request identity. Fence their writes
// in PostgreSQL before any key/role row locks, using the authorization transaction's mutex.
export class Migration20261015235000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
create function staff_api_key_mutex() returns trigger
language plpgsql set search_path from current as $$
begin
  -- Updating the generation also rejects stale Repeatable Read / Serializable snapshots.
  update staff_owner_guard set generation = generation + 1 where id = true;
  return null;
end
$$;
create trigger staff_api_key_mutex before insert or update or delete on staff_api_key_role
for each statement execute function staff_api_key_mutex();
create trigger staff_api_key_mutex before insert or update or delete on api_key
for each statement execute function staff_api_key_mutex();
`)
  }

  override async down(): Promise<void> {
    this.addSql(`
drop trigger if exists staff_api_key_mutex on api_key;
drop trigger if exists staff_api_key_mutex on staff_api_key_role;
drop function if exists staff_api_key_mutex();
`)
  }
}
