import { Migration } from "@medusajs/framework/mikro-orm/migrations"
import { CHANNEL_STOCK_SCHEMA_STATEMENTS, SEARCH_TABLE } from "../../../lib/search/schema-sql"

export class Migration20261114000000 extends Migration {
  override async up(): Promise<void> {
    for (const statement of CHANNEL_STOCK_SCHEMA_STATEMENTS) this.addSql(statement)
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "${SEARCH_TABLE}" drop column if exists "in_stock_sales_channel_ids"`)
  }
}
