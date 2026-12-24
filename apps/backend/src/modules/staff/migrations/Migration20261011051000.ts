import { Migration } from "@medusajs/framework/mikro-orm/migrations"

// The staff activity log is append-only in the database, not only in code: UPDATE is always refused, DELETE is
// refused unless the session sets `rapidfire.audit_purge = 'on'` (only src/scripts/purge-audit-log.ts does, inside
// its own transaction, for entries older than the owner's retention period; default is keep forever). TRUNCATE is
// not blocked so test databases can still be wiped. Hand-written; it changes no model.
export class Migration20261011051000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create or replace function staff_audit_entry_append_only() returns trigger as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('rapidfire.audit_purge', true), '') = 'on' then
    return old;
  end if;
  raise exception 'staff_audit_entry is append-only';
end;
$$ language plpgsql;`)
    this.addSql(`drop trigger if exists staff_audit_entry_no_change on "staff_audit_entry";`)
    this.addSql(`create trigger staff_audit_entry_no_change before update or delete on "staff_audit_entry"
for each row execute function staff_audit_entry_append_only();`)
  }

  override async down(): Promise<void> {
    this.addSql(`drop trigger if exists staff_audit_entry_no_change on "staff_audit_entry";`)
    this.addSql(`drop function if exists staff_audit_entry_append_only();`)
  }
}
