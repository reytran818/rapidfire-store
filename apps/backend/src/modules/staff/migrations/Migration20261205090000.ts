import { Migration } from "@medusajs/framework/mikro-orm/migrations"
import { STAFF_LOCK_GUARD_SQL } from "./Migration20261017120000"

// An account whose role-bearing invite acceptance is pending (staff_pending_account row with completed_at null) is
// refused on every route (role-lookup.ts, authorization.ts), so it cannot keep the store administrable and must not
// count as a live owner. Before this migration it did: an interrupted invite rollback (acceptance completed, the row
// reopened, the worker died before the role was withdrawn) left a pending "owner" that let the last usable owner
// demote, deactivate or delete themself.
//
// 1. staff_live_owner_count() leaves out accounts with an open pending row.
// 2. staff_pending_account gets the same owner-preservation triggers as staff_role_assignment, "user" and
//    auth_identity: the BEFORE statement trigger (staff_enforce_live_owner) bumps the owner-guard mutex exactly like
//    the trigger it replaces (staff_pending_account_mutex), and the deferred constraint trigger refuses a commit that
//    leaves no usable owner, so reopening a row can never take away the last usable owner.
// Tables, grants, ownership and data are untouched. Reversible: down() restores the Migration20261017120000 body and
// the plain mutex trigger.
export const STAFF_PENDING_OWNER_COUNT_SQL = `
create or replace function staff_live_owner_count() returns bigint
language sql volatile set search_path from current as $$
  select count(*) from staff_role_assignment r join "user" u on u.id = r.user_id
  where r.role = 'owner' and r.deleted_at is null and u.deleted_at is null
    and u.metadata->>'status' is distinct from 'DEACTIVATED'
    and exists (select 1 from auth_identity a where a.app_metadata->>'user_id' = u.id)
    and not exists (select 1 from staff_pending_account p where p.user_id = u.id and p.completed_at is null)
$$;
`

export const STAFF_PENDING_OWNER_TRIGGERS_SQL = `
drop trigger if exists staff_pending_account_mutex on staff_pending_account;
drop trigger if exists staff_owner_mutex on staff_pending_account;
drop trigger if exists staff_owner_commit on staff_pending_account;
create trigger staff_owner_mutex before insert or update or delete on staff_pending_account
for each statement execute function staff_enforce_live_owner();
create constraint trigger staff_owner_commit after insert or update or delete on staff_pending_account
 deferrable initially deferred for each row execute function staff_enforce_live_owner();
`

// The body Migration20261017120000 installs (pinned there by md5), restored on the way down.
export const STAFF_PREVIOUS_OWNER_COUNT_SQL = `
create or replace function staff_live_owner_count() returns bigint
language sql volatile set search_path from current as $$
  select count(*) from staff_role_assignment r join "user" u on u.id = r.user_id
  where r.role = 'owner' and r.deleted_at is null and u.deleted_at is null
    and u.metadata->>'status' is distinct from 'DEACTIVATED'
    and exists (select 1 from auth_identity a where a.app_metadata->>'user_id' = u.id)
$$;
`

export const STAFF_PREVIOUS_PENDING_TRIGGERS_SQL = `
drop trigger if exists staff_owner_commit on staff_pending_account;
drop trigger if exists staff_owner_mutex on staff_pending_account;
drop trigger if exists staff_pending_account_mutex on staff_pending_account;
create trigger staff_pending_account_mutex before insert or update or delete on staff_pending_account
for each statement execute function staff_pending_account_mutex();
`

export class Migration20261205090000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(STAFF_LOCK_GUARD_SQL)
    this.addSql(STAFF_PENDING_OWNER_COUNT_SQL)
    this.addSql(STAFF_PENDING_OWNER_TRIGGERS_SQL)
  }

  override async down(): Promise<void> {
    this.addSql(STAFF_LOCK_GUARD_SQL)
    this.addSql(STAFF_PREVIOUS_PENDING_TRIGGERS_SQL)
    this.addSql(STAFF_PREVIOUS_OWNER_COUNT_SQL)
  }
}
