import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261010211404 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "coa_extraction" add column if not exists "idempotency_key" text null;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_coa_extraction_created_by_idempotency_key" ON "coa_extraction" ("created_by", "idempotency_key") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_coa_extraction_created_by_idempotency_key";`);
    this.addSql(`alter table if exists "coa_extraction" drop column if exists "idempotency_key";`);
  }

}
