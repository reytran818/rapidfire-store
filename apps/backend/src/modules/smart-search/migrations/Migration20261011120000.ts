import { Migration } from "@medusajs/framework/mikro-orm/migrations"
import { CREATE_BUDGET_TABLE_SQL, DROP_BUDGET_TABLE_SQL } from "../../../lib/search/schema-sql"

// The monthly model-spend counter behind AI_SEARCH_MONTHLY_BUDGET_USD (src/lib/search/budget.ts).
// Idempotent, like the first migration: ensureSearchSchema() issues the same statement at runtime
// when this migration has not run yet.
export class Migration20261011120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(CREATE_BUDGET_TABLE_SQL)
  }

  override async down(): Promise<void> {
    this.addSql(DROP_BUDGET_TABLE_SQL)
  }
}
