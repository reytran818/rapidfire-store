import { Migration } from "@medusajs/framework/mikro-orm/migrations"

// Cross-module invariants must live where the writes commit. User, auth and workflow compensation use
// separate module transactions, so neither a Redis lease nor an application preflight can fence them.
export class Migration20261012010000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
create table staff_owner_guard (
  id boolean primary key default true check (id),
  generation bigint not null default 0,
  required boolean not null default false
);
insert into staff_owner_guard (id) values (true);

create function staff_live_owner_count() returns bigint
language sql volatile set search_path from current as $$
  select count(*) from staff_role_assignment r join "user" u on u.id = r.user_id
  where r.role = 'owner' and r.deleted_at is null and u.deleted_at is null
    and u.metadata->>'status' is distinct from 'DEACTIVATED'
    and exists (select 1 from auth_identity a where a.app_metadata->>'user_id' = u.id)
$$;
update staff_owner_guard set required = staff_live_owner_count() > 0;

create function staff_enforce_live_owner() returns trigger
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

-- The audit and alert request commit or roll back with the assignment, even if the process dies,
-- the Redis executor rejects during release, or HTTP returns an error after the database commits.
create table staff_role_alert (
  id text primary key,
  actor_id text,
  target_user_id text not null,
  from_role text,
  to_role text not null,
  delivered_at timestamptz,
  created_at timestamptz not null default now()
);
create index staff_role_alert_pending on staff_role_alert (created_at) where delivered_at is null;

create function staff_record_role_change(target text, actor text, was text, becomes text) returns void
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
create function staff_audit_role_assignment() returns trigger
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
create trigger staff_assignment_audit after insert or update or delete on staff_role_assignment
for each row execute function staff_audit_role_assignment();
`)
  }

  override async down(): Promise<void> {
    this.addSql(`
drop trigger if exists staff_assignment_audit on staff_role_assignment;
drop function if exists staff_audit_role_assignment();
drop function if exists staff_record_role_change(text, text, text, text);
drop table if exists staff_role_alert;
drop trigger if exists staff_owner_commit on staff_role_assignment;
drop trigger if exists staff_owner_mutex on staff_role_assignment;
drop trigger if exists staff_owner_commit on "user";
drop trigger if exists staff_owner_mutex on "user";
drop trigger if exists staff_owner_commit on auth_identity;
drop trigger if exists staff_owner_mutex on auth_identity;
drop function if exists staff_enforce_live_owner();
drop function if exists staff_live_owner_count();
drop table if exists staff_owner_guard;
`)
  }
}
