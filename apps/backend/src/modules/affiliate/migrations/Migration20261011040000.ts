import { Migration } from "@medusajs/framework/mikro-orm/migrations"

// The commission ledger is append-only: the database refuses UPDATE and DELETE on it (TRUNCATE is not blocked, so
// test data can still be wiped). Hand-written; it changes no model, so `medusa db:generate` has nothing to add.
export class Migration20261011040000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`create or replace function affiliate_ledger_entry_append_only() returns trigger as $$
begin
  raise exception 'affiliate_ledger_entry is append-only';
end;
$$ language plpgsql;`)
    this.addSql(`drop trigger if exists affiliate_ledger_entry_no_change on "affiliate_ledger_entry";`)
    this.addSql(`create trigger affiliate_ledger_entry_no_change before update or delete on "affiliate_ledger_entry"
for each row execute function affiliate_ledger_entry_append_only();`)
  }

  override async down(): Promise<void> {
    this.addSql(`drop trigger if exists affiliate_ledger_entry_no_change on "affiliate_ledger_entry";`)
    this.addSql(`drop function if exists affiliate_ledger_entry_append_only();`)
  }
}
