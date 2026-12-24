import { EntitySchema } from "@medusajs/framework/mikro-orm/core"
import { MikroORM } from "@medusajs/framework/mikro-orm/postgresql"
import { InventoryModuleService } from "@medusajs/inventory/dist/services"
import { applyLockedImport, rollbackLockedImport } from "../locked-write"
import { prepareApply } from "../service"
import { planImportRollback } from "../rollback-service"
import { settleItems } from "../../settle"

jest.mock("../service", () => ({ prepareApply: jest.fn(), flushLedger: jest.fn() }))
jest.mock("../rollback-service", () => ({ planImportRollback: jest.fn() }))
jest.mock("../../settle", () => ({ dbOf: (scope: any) => scope.resolve("__pg_connection__"), settleItems: jest.fn() }))

const StockProbe = new EntitySchema({
  name: "StockProbe",
  tableName: "inventory_level",
  schema: "pg_temp",
  properties: { id: { type: "string", primary: true }, stocked_quantity: { type: "number" } },
})

// A real ORM manager, real Medusa adjustment and real PostgreSQL commit. All
// tables are session-local temporary fixtures, destroyed when the pool closes.
describe("stock import PostgreSQL transaction boundary", () => {
  let orm: MikroORM
  let db: any
  let scope: any
  let failAfterAdjustment = false
  let failCommit = false
  let transactionOpen = false
  const emittedDuringTransaction: boolean[] = []
  const emit = jest.fn(async (_messages: unknown, _options: unknown) => { emittedDuringTransaction.push(transactionOpen) })
  const change = { inventory_item_id: "pool", location_id: "warehouse", sku: "flower-pool", label: "Flower", delta: -896, before: 1792, after: 896, rows: [2], stock_unit: "half_gram" as const }
  const input = { import_id: "import", actor_id: null, rows: [2] }

  beforeAll(async () => {
    const clientUrl = process.env.DATABASE_URL
    if (!clientUrl) throw new Error("This suite requires DATABASE_URL for a test database.")
    orm = await MikroORM.init({ clientUrl, entities: [StockProbe], pool: { min: 1, max: 1 } })
    db = orm.em.getKnex()
    await db.raw("create temporary table inventory_level (id text primary key, stocked_quantity numeric not null)")
    await db.raw("create temporary table commit_guard (id int primary key)")
    await db.raw("insert into pg_temp.commit_guard values (1)")
    await db.raw("create temporary table inventory_movement (stocked numeric, guard_id int references pg_temp.commit_guard(id) deferrable initially deferred)")
    await db.raw("create temporary table stock_import (id text primary key, status text, applied jsonb, rollback jsonb, deleted_at timestamptz, updated_at timestamptz, rolled_back_by text, rolled_back_at timestamptz)")
    const repository = {
      getFreshManager: () => orm.em.fork(),
      transaction: async (fn: any) => {
        transactionOpen = true
        try { return await orm.em.fork().transactional(fn) } finally { transactionOpen = false }
      },
      serialize: async (data: any) => data,
    }
    const inventory = new InventoryModuleService({
      baseRepository: repository,
      event_bus: { emit },
      inventoryLevelService: {
        list: async (_filter: any, _config: any, context: any) => (context.transactionManager ?? orm.em.fork()).find("StockProbe", {}),
        update: async (data: any, context: any) => {
          const manager = context.transactionManager ?? orm.em.fork()
          const entity = await manager.findOneOrFail("StockProbe", { id: data.id })
          manager.assign(entity, { stocked_quantity: Number(data.stocked_quantity) })
          manager.persist(entity)
          context.messageAggregator.saveRawMessageData({ eventName: "inventory.inventory-level.updated", source: "inventory", object: "inventory_level", action: "updated", data: { id: "level" } })
          return entity
        },
      },
      inventoryItemService: {}, reservationItemService: {},
    } as never, {} as never)
    const ledger = { retrieveStockImport: async () => ({ location_id: "warehouse", preview: { plan: { rows: [{ inventory_item_id: "pool" }] } } }) }
    scope = { resolve: (key: string) => key === "__pg_connection__" ? db : key === "inventory" ? inventory : key === "inventoryLedger" ? ledger : key === "event_bus" ? { emit } : { execute: async (_keys: any, fn: any) => fn() } }
  })

  afterAll(async () => { await orm?.close(true) })

  beforeEach(async () => {
    failAfterAdjustment = false
    failCommit = false
    emit.mockClear()
    emittedDuringTransaction.length = 0
    await db.raw("truncate pg_temp.inventory_level, pg_temp.inventory_movement, pg_temp.stock_import")
    await db.raw("insert into pg_temp.inventory_level values ('level', 1792)")
    await db.raw("insert into pg_temp.stock_import (id, status) values ('import', 'previewed')")
    jest.mocked(prepareApply).mockImplementation(async (scoped) => {
      await scoped.resolve<any>("__pg_connection__").raw("update pg_temp.stock_import set status = 'applied' where id = 'import'")
      return { import_id: "import", location_id: "warehouse", changes: [change], skipped: [], warnings: [] }
    })
    jest.mocked(planImportRollback).mockResolvedValue({ changes: [change], items: [{ kind: "restore", inventory_item_id: "pool", location_id: "warehouse", sku: "flower-pool", label: "Flower", from: 896, to: 1792, adjustment: 896 }] })
    jest.mocked(settleItems).mockImplementation(async (scoped) => {
      const tx = scoped.resolve<any>("__pg_connection__")
      await tx.raw("insert into pg_temp.inventory_movement select stocked_quantity, ? from pg_temp.inventory_level", [failCommit ? 2 : 1])
      if (failAfterAdjustment) throw new Error("failure after adjustment")
      return []
    })
  })

  async function snapshot() {
    const stock = (await db.raw("select stocked_quantity::int as stock from pg_temp.inventory_level")).rows[0].stock
    const record = (await db.raw("select status, applied, rollback from pg_temp.stock_import")).rows[0]
    const ledger = (await db.raw("select stocked::int from pg_temp.inventory_movement")).rows
    return { stock, ...record, ledger }
  }

  it.each([false, true])("commits the actual adjustment and records together, undo=%s", async (undo) => {
    if (undo) {
      await db.raw("update pg_temp.inventory_level set stocked_quantity = 896")
      await db.raw("update pg_temp.stock_import set status = 'applied'")
    }
    await (undo ? rollbackLockedImport(scope, input) : applyLockedImport(scope, input))
    expect(await snapshot()).toMatchObject({ stock: undo ? 1792 : 896, status: undo ? "rolled_back" : "applied", ledger: [{ stocked: undo ? 1792 : 896 }] })
    expect(emittedDuringTransaction).toEqual([false])
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledWith([expect.objectContaining({ name: "inventory.inventory-level.updated", data: { id: "level" } })], { internal: true })
  })

  it.each([
    [false, "after adjustment"], [true, "after adjustment"],
    [false, "at commit"], [true, "at commit"],
  ])("rolls back stock, status and ledger %s %s", async (undo, failure) => {
    if (undo) {
      await db.raw("update pg_temp.inventory_level set stocked_quantity = 896")
      await db.raw("update pg_temp.stock_import set status = 'applied'")
    }
    const before = await snapshot()
    failAfterAdjustment = failure === "after adjustment"
    failCommit = failure === "at commit"
    await expect(undo ? rollbackLockedImport(scope, input) : applyLockedImport(scope, input)).rejects.toThrow(failCommit ? /foreign key/ : /failure after adjustment/)
    expect(await snapshot()).toEqual(before)
    expect(emit).not.toHaveBeenCalled()
    failAfterAdjustment = false
    failCommit = false
    await (undo ? rollbackLockedImport(scope, input) : applyLockedImport(scope, input))
    expect(await snapshot()).toMatchObject({ stock: undo ? 1792 : 896, ledger: [{ stocked: undo ? 1792 : 896 }] })
  })
  it.each([false, true])("saves events with the committed result, replays once and retries delivery after publication failure, undo=%s", async (undo) => {
    if (undo) {
      await db.raw("update pg_temp.inventory_level set stocked_quantity = 896")
      await db.raw("update pg_temp.stock_import set status = 'applied'")
    }
    emit.mockRejectedValueOnce(new Error("event bus unavailable")).mockRejectedValueOnce(new Error("event bus unavailable"))
    const run = () => undo ? rollbackLockedImport(scope, input) : applyLockedImport(scope, input)
    const result = await run()
    expect((await snapshot())[undo ? "rollback" : "applied"].event_delivery.pending).toBe(true)
    expect(await run()).toEqual(result)
    expect((await snapshot()).ledger).toHaveLength(1)
    expect((await snapshot())[undo ? "rollback" : "applied"].event_delivery.pending).toBe(true)
    await require("../event-delivery").deliverStockImportEvents(scope)
    expect((await snapshot())[undo ? "rollback" : "applied"].event_delivery.pending).toBe(false)
    expect(emit).toHaveBeenCalledTimes(3)
    const field = undo ? "rollback" : "applied"
    await db.raw(`update pg_temp.stock_import set ${field} = ${field} - 'result'`)
    expect(await run()).toEqual(result)
    expect((await snapshot()).ledger).toHaveLength(1)
  })

})
