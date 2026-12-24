import { Migration } from "@medusajs/framework/mikro-orm/migrations"

export class Migration20261013010000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
alter table staff_role_alert add column retry_state text not null default 'pending'
  check (retry_state in ('pending', 'reconcile'));
alter table staff_role_alert add column reconcile_after timestamptz;
create index staff_role_alert_retry on staff_role_alert (created_at, id)
  where delivered_at is null and retry_state = 'pending';
create index staff_role_alert_reconcile on staff_role_alert (reconcile_after, id)
  where delivered_at is null and retry_state = 'reconcile';
create table staff_role_alert_attempt (
  idempotency_key text primary key,
  state text not null check (state in ('prepared', 'dispatched', 'accepted')),
  provider_receipt text,
  prepared_at timestamptz not null default now(),
  dispatched_at timestamptz,
  accepted_at timestamptz
);
`)
  }

  override async down(): Promise<void> {
    this.addSql(`
drop table staff_role_alert_attempt;
drop index staff_role_alert_reconcile;
drop index staff_role_alert_retry;
alter table staff_role_alert drop column reconcile_after;
alter table staff_role_alert drop column retry_state;
`)
  }
}
