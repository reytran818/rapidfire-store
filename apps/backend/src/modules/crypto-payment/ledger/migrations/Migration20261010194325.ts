import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010194325 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "crypto_session_state" drop constraint if exists "crypto_session_state_status_check";`);

    this.addSql(`alter table if exists "crypto_session_state" add column if not exists "alerted_at" timestamptz null;`);
    this.addSql(`alter table if exists "crypto_session_state" add constraint "crypto_session_state_status_check" check("status" in ('idle', 'awaiting', 'confirming', 'verified', 'completed', 'flagged', 'closed', 'orphaned', 'expired'));`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "crypto_session_state" drop constraint if exists "crypto_session_state_status_check";`);

    this.addSql(`alter table if exists "crypto_session_state" drop column if exists "alerted_at";`);

    this.addSql(`alter table if exists "crypto_session_state" add constraint "crypto_session_state_status_check" check("status" in ('idle', 'awaiting', 'confirming', 'verified', 'completed', 'flagged', 'closed', 'orphaned'));`);
  }

}
