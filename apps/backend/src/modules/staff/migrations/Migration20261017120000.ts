import { Migration } from "@medusajs/framework/mikro-orm/migrations"

// Reinstalls the owner-preservation and role-audit trigger functions and triggers at their current bodies. Needed
// because a database can hold an older body than the code expects (Migration20261012010000 shipped in more than one
// shape), and a migration that already ran is never run again. Idempotent (create or replace, drop trigger if exists).
// The bodies are identical to Migration20261012010000; the drift test (staff-functions.spec.ts) fails if they diverge.
// Tables, the guard row and the data are untouched, so no owner or audit row changes.
export const STAFF_FUNCTIONS_SQL = `
create or replace function staff_live_owner_count() returns bigint
language sql volatile set search_path from current as $$
  select count(*) from staff_role_assignment r join "user" u on u.id = r.user_id
  where r.role = 'owner' and r.deleted_at is null and u.deleted_at is null
    and u.metadata->>'status' is distinct from 'DEACTIVATED'
    and exists (select 1 from auth_identity a where a.app_metadata->>'user_id' = u.id)
$$;
create or replace function staff_enforce_live_owner() returns trigger
language plpgsql set search_path from current as $$
declare must_keep boolean;
begin
  if TG_WHEN = 'BEFORE' then
    -- A real row UPDATE is intentional: it holds through commit, cannot expire, and forces a
    -- serialization failure for a stale REPEATABLE READ / SERIALIZABLE snapshot after a waiter resumes.
    -- Acquire before module row locks. Every guarded table uses this exact same function.
    update staff_owner_guard set generation = generation + 1 where id = true;
    if staff_live_owner_count() > 0 then
      update staff_owner_guard set required = true where id = true and not required;
    end if;
    return null;
  end if;
  select required into strict must_keep from staff_owner_guard where id = true;
  if staff_live_owner_count() > 0 then
    update staff_owner_guard set required = true where id = true and not required;
  elsif must_keep then
    raise exception 'Keep at least one owner: assign another active, bound owner first.' using errcode = '23514';
  end if;
  return null;
end
$$;

create or replace function staff_record_role_change(target text, actor text, was text, becomes text) returns void
language plpgsql set search_path from current as $$
declare entry text;
begin
  if was is not distinct from becomes then return; end if;
  entry := 'stfaud_' || md5(random()::text || clock_timestamp()::text);
  insert into staff_audit_entry
    (id, actor_id, actor_role, action, outcome, source, target_type, target_id, summary, changes)
  values (entry, actor, case when actor = target then was else
      (select role from staff_role_assignment where user_id = actor and deleted_at is null limit 1) end, 'staff.role_changed', 'ok', 'explicit', 'user', target,
    'role ' || coalesce(was, 'none') || ' -> ' || coalesce(becomes, 'none'),
    jsonb_build_object('before', jsonb_build_object('role', was), 'after', jsonb_build_object('role', becomes)));
  perform set_config('rapidfire.staff_role_entry', entry, true);
  if becomes in ('owner', 'manager') then
    insert into staff_role_alert (id, actor_id, target_user_id, from_role, to_role)
    values (entry, actor, target, was, becomes);
  end if;
end
$$;
create or replace function staff_audit_role_assignment() returns trigger
language plpgsql set search_path from current as $$
declare was text; becomes text; actor text;
begin
  if TG_OP <> 'INSERT' and OLD.deleted_at is null then was := OLD.role; end if;
  if TG_OP <> 'DELETE' and NEW.deleted_at is null then becomes := NEW.role; end if;
  if TG_OP = 'DELETE' then
    perform staff_record_role_change(OLD.user_id, nullif(current_setting('rapidfire.staff_actor', true), ''), was, null);
  else
    actor := coalesce(nullif(current_setting('rapidfire.staff_actor', true), ''), nullif(NEW.assigned_by, 'script'));
    if TG_OP = 'UPDATE' and OLD.user_id is distinct from NEW.user_id then
      perform staff_record_role_change(OLD.user_id, actor, was, null);
      was := null;
    end if;
    perform staff_record_role_change(NEW.user_id, actor, was, becomes);
  end if;
  return null;
end
$$;
`

export const STAFF_TRIGGERS_SQL = `
drop trigger if exists staff_owner_mutex on staff_role_assignment;
drop trigger if exists staff_owner_commit on staff_role_assignment;
drop trigger if exists staff_owner_mutex on "user";
drop trigger if exists staff_owner_commit on "user";
drop trigger if exists staff_owner_mutex on auth_identity;
drop trigger if exists staff_owner_commit on auth_identity;
drop trigger if exists staff_assignment_audit on staff_role_assignment;
create trigger staff_owner_mutex before insert or update or delete on staff_role_assignment
for each statement execute function staff_enforce_live_owner();
create constraint trigger staff_owner_commit after insert or update or delete on staff_role_assignment
 deferrable initially deferred for each row execute function staff_enforce_live_owner();
create trigger staff_owner_mutex before insert or update or delete on "user"
for each statement execute function staff_enforce_live_owner();
create constraint trigger staff_owner_commit after insert or update or delete on "user"
 deferrable initially deferred for each row execute function staff_enforce_live_owner();
create trigger staff_owner_mutex before insert or update or delete on auth_identity
for each statement execute function staff_enforce_live_owner();
create constraint trigger staff_owner_commit after insert or update or delete on auth_identity
 deferrable initially deferred for each row execute function staff_enforce_live_owner();
create trigger staff_assignment_audit after insert or update or delete on staff_role_assignment
for each row execute function staff_audit_role_assignment();
`

// DROP/CREATE TRIGGER take table locks on "user" and auth_identity until the migration transaction commits. Fail fast
// (and roll back, leaving everything as it was) instead of queueing behind a long transaction and stalling sign-ins.
export const STAFF_LOCK_GUARD_SQL = `set local lock_timeout = '5s';`

export class Migration20261017120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(STAFF_LOCK_GUARD_SQL)
    this.addSql(STAFF_FUNCTIONS_SQL)
    this.addSql(STAFF_TRIGGERS_SQL)
  }

  override async down(): Promise<void> {
    // Intentionally empty: the functions must stay installed; Migration20261012010000 owns removal.
  }
}
