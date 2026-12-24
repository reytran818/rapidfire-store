import { Migration } from "@medusajs/framework/mikro-orm/migrations"
import { CREATE_EXTENSION_SQL, CREATE_INDEXES_SQL, CREATE_TABLE_SQL, DROP_TABLE_SQL } from "../../../lib/search/schema-sql"

// pg_trgm (typo tolerance), the search document table, its tsvector GIN index
// and trigram GIN indexes. Every statement is idempotent: the runtime
// ensureSearchSchema() issues the same SQL when this migration has not run.
export class Migration20261011000000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(CREATE_EXTENSION_SQL)
    this.addSql(CREATE_TABLE_SQL)
    for (const statement of CREATE_INDEXES_SQL) {
      this.addSql(statement)
    }
  }

  override async down(): Promise<void> {
    this.addSql(DROP_TABLE_SQL)
  }
}
