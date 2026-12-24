import { readdirSync } from "fs"
import { join } from "path"
import knex, { Knex } from "knex"
import RecommendationsModuleService from "../service"
import { modulePersistence } from "../../../lib/recommendations/snapshot-store"
import { row, snapshotOf } from "../../../lib/recommendations/__tests__/fixtures"

// Uses the configured test database. All test DDL and rows are rolled back.
const databaseUrl = process.env.DATABASE_URL

describe("recommendation snapshot migration", () => {
  let db: ReturnType<typeof knex>

  beforeAll(() => {
    if (!databaseUrl) throw new Error("This suite requires DATABASE_URL for a test database")
    db = knex({ client: "pg", connection: databaseUrl, pool: { min: 0, max: 1 } })
  })

  afterAll(async () => { await db?.destroy() })

  it.each([false, true])("preserves payloads and supports repeated migration, legacy table=%s", async (legacy) => {
    const file = readdirSync(join(__dirname, "../migrations")).find((name) => /^Migration.*\.ts$/.test(name))!
    const migrationExports = await import(join(__dirname, "../migrations", file))
    const MigrationClass = Object.values(migrationExports)[0] as { prototype: { up(): Promise<void> } }
    const sql: string[] = []
    await MigrationClass.prototype.up.call({ addSql: (statement: string) => { sql.push(statement) } })
    const tx = await db.transaction()
    try {
      await tx.raw('create schema "recs_migration_test"')
      await tx.raw('set local search_path to "recs_migration_test"')
      const original = snapshotOf([
        row("A", { sizes: [
          { id: "A_v1", denomination: 0.125, price: 40 },
          { id: "A_v2", denomination: 0.25, price: 60 },
        ] }),
        row("B"),
      ])
      if (legacy) {
        await tx.raw('create table recommendation_snapshot (id text primary key, built_at timestamptz not null, payload jsonb not null)')
        await tx.raw('insert into recommendation_snapshot values (?, ?, ?::jsonb)', ["current", original.built_at, JSON.stringify(original)])
      }
      for (let run = 0; run < 2; run++) for (const statement of sql) await tx.raw(statement)
      const service = Object.create(RecommendationsModuleService.prototype)
      const context = { transactionManager: { execute: (statement: string, bindings: readonly Knex.RawBinding[]) => tx.raw(statement, bindings) } }
      const persistence = modulePersistence({
        listRecommendationSnapshots: async (_filter, config) => tx("recommendation_snapshot").where({ id: "current" }).select(config.select),
        writeSnapshot: (snapshot) => service.writeSnapshot_(snapshot, context),
      })
      expect(await persistence.read()).toEqual(legacy ? original : null)
      await persistence.write(original)
      const replacement = { ...snapshotOf([row("A")]), built_at: new Date(Date.parse(original.built_at) + 1000).toISOString() }
      await Promise.all([persistence.write(replacement), persistence.write(replacement)])
      expect(await persistence.read()).toEqual(replacement)
      expect(await persistence.readBuiltAt()).toBe(replacement.built_at)
      expect(await tx("recommendation_snapshot").count("*")).toEqual([{ count: "1" }])
    } finally {
      await tx.rollback()
    }
  })
})
