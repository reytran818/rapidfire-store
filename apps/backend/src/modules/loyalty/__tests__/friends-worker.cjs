// Second process for the module integration test. Do not use the schema-resetting
// test runner here. It is owned by the parent for the duration of this race.
const { initModules, TestDatabaseUtils, MockEventBusService } = require("@medusajs/test-utils")
const { isSharedConnectionSymbol, Modules, ContainerRegistrationKeys: keys } = require("@medusajs/framework/utils")
const { settle } = require("../lib/friends")

async function run() {
  const name = process.env.DB_TEMP_NAME
  if (!/^rf_itest_[a-z0-9_]+$/.test(name)) throw new Error("Disposable database required")
  const database = { clientUrl: TestDatabaseUtils.getDatabaseURL(name), schema: "public" }
  const modulesConfig = {
    loyalty: { resolve: "./src/modules/loyalty", options: { database, [isSharedConnectionSymbol]: true } },
  }
  const { medusaApp, shutdown } = await initModules({
    databaseConfig: database,
    modulesConfig,
    injectedDependencies: {
      [Modules.EVENT_BUS]: new MockEventBusService(),
      [keys.LOGGER]: console,
      [keys.CONFIG_MODULE]: { modules: modulesConfig },
    },
  })
  try {
    await medusaApp.modules.loyalty.friendTransaction(async (db, adjust) => {
      if (process.argv[3] === "compensate") {
        await db.execute("select pg_advisory_xact_lock(1230)")
        process.send("authorizing")
        await new Promise(resolve => process.once("message", resolve))
        await db.execute("delete from order_cart where order_id = 'first'")
        await db.execute('delete from "order" where id = ?', ["first"])
        return
      }
      if (process.argv[3] === "interrupt") {
        await settle(db, async input => {
          await adjust(input)
          process.send("adjusted")
          await new Promise(resolve => process.once("message", resolve))
          throw new Error("Worker was not interrupted")
        }, process.argv[2], async () => ({
          orderId: "first", affiliate: false, eligible: true, conflict: null,
          canceled: false, paidAt: new Date(), remaining: 6000,
        }))
        return
      }
      process.send("ready")
      await settle(db, adjust, process.argv[2], async () => ({
        orderId: "order_one", affiliate: false, eligible: true, conflict: null,
        canceled: false, paidAt: new Date(), remaining: 6000,
      }))
    })
  } finally {
    await shutdown()
  }
}
run().then(() => process.exit(0), err => {
  console.error("Friend worker failed", err.name, err.code)
  process.exit(1)
})
