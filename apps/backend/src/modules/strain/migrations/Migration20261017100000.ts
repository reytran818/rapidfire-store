import { Migration } from "@medusajs/framework/mikro-orm/migrations";

// lab_certified: true only when a real certificate stands behind the lab numbers (agent-signals.ts isCoaBacked):
// the AI reader saved them (data_source coa_ai), or the legacy profile has BOTH a certificate link and a test date
// and no hand edit or bulk import after it. Maintained by the lab writes; this backfills existing rows once.
export class Migration20261017100000 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "strain_profile" add column if not exists "lab_certified" boolean not null default false;`);
    this.addSql(`update "strain_profile" set "lab_certified" = true where "deleted_at" is null and ("data_source" = 'coa_ai' or ("data_source" is null and trim(coalesce("coa_url", '')) <> '' and "lab_tested_at" is not null));`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "strain_profile" drop column if exists "lab_certified";`);
  }

}
