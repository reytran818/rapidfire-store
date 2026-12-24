import { schemaCoverage } from "../../src/lib/data-requests/schema-coverage"

it("CCPA6: every table and column in the provisioned migrated lane schema has a reviewed treatment", async () => {
  const { Pool } = require("@medusajs/framework/pg")
  const database = new URL(process.env.DATABASE_URL!)
  if (database.hostname !== "127.0.0.1" || database.port !== "5432" || !/^\/rl_[a-z0-9_]+$/.test(database.pathname)) {
    throw new Error("Schema coverage requires an explicitly provisioned lane database")
  }
  const pool = new Pool({ connectionString: database.toString() })
  try {
    // Read schema metadata only. Never select customer, order or other stored records.
    const result = await pool.query("select table_schema, table_name, column_name from information_schema.columns where table_schema not in ('pg_catalog', 'information_schema') and table_schema not like 'pg_%'")
    expect(result.rows.length).toBeGreaterThan(100)
    expect(schemaCoverage(result.rows)).toEqual([])
  } finally { await pool.end() }
})
