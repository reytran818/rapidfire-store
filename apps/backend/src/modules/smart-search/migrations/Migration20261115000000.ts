import { Migration } from "@medusajs/framework/mikro-orm/migrations"
import { SEARCH_TABLE, VARIANT_SCHEMA_STATEMENTS } from "../../../lib/search/schema-sql"

export class Migration20261115000000 extends Migration {
  override async up(): Promise<void> {
    for (const statement of VARIANT_SCHEMA_STATEMENTS) this.addSql(statement)
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "${SEARCH_TABLE}" drop column if exists "variants"`)
  }
}
