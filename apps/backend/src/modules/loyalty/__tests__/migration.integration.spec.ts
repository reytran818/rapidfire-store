import { TestDatabaseUtils } from "@medusajs/test-utils"
import { MikroORM } from "@medusajs/framework/mikro-orm/postgresql"
import { Migration20261010170643 } from "../migrations/Migration20261010170643"
import { Migration20261011051035 } from "../migrations/Migration20261011051035"
import { readdirSync } from "fs"
import { join } from "path"

jest.setTimeout(60000)

// Replay committed SQL in an empty schema and in the original deployed schema, inside the supplied test database.
// Never creates or drops a database. The schemas contain only this suite's synthetic loyalty rows.
describe("loyalty deployment migrations", () => {
  it.each(["fresh", "upgrade"])("installs the complete rewards schema on %s", async (mode) => {
    if (!process.env.DB_TEMP_NAME) throw new Error("Set DB_TEMP_NAME to an existing test database")
    const schema = `loyalty_migration_${mode}_test`
    const orm = await MikroORM.init({
      ...TestDatabaseUtils.getMikroOrmConfig({ mikroOrmEntities: [], clientUrl: TestDatabaseUtils.getDatabaseURL(process.env.DB_TEMP_NAME), schema }),
      discovery: { warnWhenNoEntities: false },
      pool: { min: 0, max: 1 },
    })
    const connection = orm.em.getConnection()
    const apply = async (MigrationType: typeof Migration20261010170643) => {
      const migration = new MigrationType(orm.em.getDriver(), orm.config)
      await migration.up()
      for (const sql of migration.getQueries()) await connection.execute(sql)
    }
    try {
      await connection.execute(`create schema "${schema}"`)
      await connection.execute(`set search_path to "${schema}"`)
      await apply(Migration20261010170643)
      if (mode === "upgrade") {
        await connection.execute("insert into loyalty_account (id, customer_id, store_credit_cents) values ('test-account', 'test-customer', 1250)")
        await connection.execute("insert into loyalty_ledger_entry (id, account_id, delta_credit_cents, reason) values ('test-opening', 'test-account', 1250, 'opening_balance')")
      }
      await apply(Migration20261011051035)
      const repairFiles = readdirSync(join(__dirname, "../migrations")).filter((f) => /^Migration.*\.ts$/.test(f) && f > "Migration20261011051035.ts").sort()
      expect(repairFiles.length).toBeGreaterThan(0)
      for (const file of repairFiles) {
        const exported = await import(`../migrations/${file.replace(/\.ts$/, "")}`)
        await apply(exported[file.replace(/\.ts$/, "")])
      }
      const columns = await connection.execute<Array<{ table_name: string; column_name: string }>>("select table_name, column_name from information_schema.columns where table_schema = ?", [schema])
      for (const [table, names] of Object.entries({
        loyalty_account: ["clawback_cents"],
        loyalty_ledger_entry: ["delta_clawback_cents", "idempotency_key"],
        loyalty_earning: ["account_id", "order_id", "basis_cents", "target_cents", "applied_cents", "seq", "release_at"],
        loyalty_hold: ["account_id", "customer_id", "cart_id", "amount_cents", "status", "credit_line_id"],
        loyalty_setting: ["key", "program_enabled", "program_enabled_since", "earn_tiers"],
      })) for (const name of names) expect(columns).toContainEqual({ table_name: table, column_name: name })
      await connection.execute("insert into loyalty_setting (key) values ('default')")
      expect((await connection.execute("select program_enabled from loyalty_setting"))[0].program_enabled).toBe(false)
      if (mode === "upgrade") expect((await connection.execute("select store_credit_cents from loyalty_account where id = 'test-account'"))[0].store_credit_cents).toBe(1250)
      else await connection.execute("insert into loyalty_account (id, customer_id) values ('test-account', 'test-customer')")
      await connection.execute("insert into loyalty_ledger_entry (id, account_id, reason, idempotency_key) values ('entry-a', 'test-account', 'earned', 'earn:one:1')")
      await expect(connection.execute("insert into loyalty_ledger_entry (id, account_id, reason, idempotency_key) values ('entry-b', 'test-account', 'earned', 'earn:one:1')")).rejects.toThrow()
      await connection.execute("insert into loyalty_hold (id, account_id, customer_id, cart_id, amount_cents) values ('hold-a', 'test-account', 'test-customer', 'cart-a', 100)")
      await expect(connection.execute("insert into loyalty_hold (id, account_id, customer_id, cart_id, amount_cents) values ('hold-b', 'test-account', 'test-customer', 'cart-a', 100)")).rejects.toThrow()
      await connection.execute("insert into loyalty_earning (id, account_id, customer_id, order_id, basis_cents, rate_percent, earned_cents) values ('earn-a', 'test-account', 'test-customer', 'order-a', 10000, 2, 200)")
      await expect(connection.execute("insert into loyalty_earning (id, account_id, customer_id, order_id, basis_cents, rate_percent, earned_cents) values ('earn-b', 'test-account', 'test-customer', 'order-a', 10000, 2, 200)")).rejects.toThrow()
    } finally {
      await connection.execute(`drop schema if exists "${schema}" cascade`)
      await orm.close()
    }
  })
})
