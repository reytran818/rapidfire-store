import { Migration } from "@medusajs/framework/mikro-orm/migrations"

// Server-only acceptance state for accounts created from a role-bearing staff invite (lib/staff/account-creation.ts).
// Keyed by the user id the server picks BEFORE the user row exists, so the account is refused from its first commit.
// No client route can write this table (user metadata is self-editable; this is not). completed_at is written in the
// same transaction as the invite's role, so a completed acceptance can never be locked out by a later cleanup failure.
// Writes serialize with transaction authorization through the owner-guard row, like the API key role table.
export const STAFF_PENDING_ACCOUNT_SQL = `
create table if not exists staff_pending_account (
  user_id text primary key,
  invite_id text not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create or replace function staff_pending_account_mutex() returns trigger
language plpgsql set search_path from current as $$
begin
  update staff_owner_guard set generation = generation + 1 where id = true;
  return null;
end
$$;
drop trigger if exists staff_pending_account_mutex on staff_pending_account;
create trigger staff_pending_account_mutex before insert or update or delete on staff_pending_account
for each statement execute function staff_pending_account_mutex();
`

export class Migration20261204130000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(STAFF_PENDING_ACCOUNT_SQL)
  }

  override async down(): Promise<void> {
    this.addSql(`
drop trigger if exists staff_pending_account_mutex on staff_pending_account;
drop function if exists staff_pending_account_mutex();
drop table if exists staff_pending_account;
`)
  }
}
