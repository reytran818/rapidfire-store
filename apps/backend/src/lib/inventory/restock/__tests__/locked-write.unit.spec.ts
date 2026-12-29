import { InventoryModuleService } from "@medusajs/inventory/dist/services"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { applyLockedImport, rollbackLockedImport } from "../locked-write"
import { flushLedger, prepareApply } from "../service"
import { planImportRollback } from "../rollback-service"
import { settleItems } from "../../settle"
import { parseRestockGrid } from "../sheet"
import { planRestock } from "../match"
import * as catalog from "../catalog-index"
import { assertBulkAverageUnmoved } from "../../../costing/average-guard"

jest.mock("../service", () => ({ prepareApply: jest.fn(), releaseImport: jest.fn(), flushLedger: jest.fn() }))
jest.mock("../catalog-index", () => ({ loadCatalogIndex: jest.fn() }))
jest.mock("../../../costing/average-guard", () => ({ ...jest.requireActual("../../../costing/average-guard"), assertBulkAverageUnmoved: jest.fn(async () => false) }))
jest.mock("../rollback-service", () => ({ planImportRollback: jest.fn() }))
jest.mock("../../settle", () => ({ dbOf: (scope: any) => scope.resolve("__pg_connection__"), settleItems: jest.fn(), pgArray: jest.requireActual("../../settle").pgArray }))

const change = { inventory_item_id: "pool", location_id: "warehouse", sku: "flower-pool", label: "Flower", delta: -896, before: 1792, after: 896, rows: [2], stock_unit: "half_gram" as const, removal_reason: "moved_to_wholesale", note: "Supplier adjustment" }
const input = { import_id: "import", rows: [2], actor_id: "staff" }
type State = { stock: number; status: string; ledger: number[]; recorded: boolean; applied?: any; rollback?: any }

// Real Medusa adjustInventory and its context/transaction decorators. Only the
// persistence adapter is in memory, with separate committed and staged state.
function fixture(undo = false) {
  let locked = false
  let committed: State = { stock: undo ? 896 : 1792, status: undo ? "applied" : "previewed", ledger: [], recorded: false }
  let failCommit = false
  let failRecord = false
  let sqlTransaction = false
  let failEmit = false
  const emit = jest.fn(async () => { if (failEmit) throw new Error("event bus unavailable") })
  const state = (context?: any): State => context?.transactionManager?.state ?? committed
  const rawFor = (current: () => State) => jest.fn(async (sql: string, args: any[] = []) => {
    if (sql.includes("from inventory_level")) return { rows: [{ inventory_item_id: "pool", location_id: "warehouse", stocked: current().stock, reserved: 0 }] }
    if (sql.includes("from inventory_movement m")) return { rows: current().ledger.slice(1).map(() => ({ inventory_item_id: "pool", location_id: "warehouse", reason: "unattributed" })) }
    if (sql.startsWith("select status")) return { rows: [{ status: current().status, applied: current().applied, rollback: current().rollback }] }
    if (sql.startsWith("select id,")) return { rows: current().applied?.event_delivery?.pending || current().rollback?.event_delivery?.pending ? [{ id: "import", applied: current().applied, rollback: current().rollback }] : [] }
    if (sql === "claim") current().status = "applied"
    if (sql === "ledger") current().ledger.push(current().stock)
    if (sql.startsWith("update stock_import set updated_at")) return { rows: [] }
    if (sql.startsWith("update stock_import")) {
      if (failRecord) throw new Error("recording failed")
      current().recorded = true
      if (sql.includes("event_delivery,pending")) {
        const column = sql.includes("set applied") ? "applied" : "rollback"
        current()[column].event_delivery.pending = false
      } else if (sql.includes("event_delivery")) {
        const column = sql.includes("set applied") ? "applied" : "rollback"
        current()[column] = { ...current()[column], event_delivery: JSON.parse(args[0]) }
      } else {
        const column = sql.includes("set applied") ? "applied" : "rollback"
        current()[column] = JSON.parse(args[0])
      }
      if (sql.includes("rolled_back")) current().status = "rolled_back"
    }
    return { rows: [] }
  })
  const transaction = async (fn: any) => {
    expect(locked).toBe(true)
    const staged = structuredClone(committed)
    const trx: any = { raw: rawFor(() => staged), transaction: async (fn: any) => fn(trx) }
    const manager = { state: staged, getTransactionContext: () => trx, flush: jest.fn(async () => undefined) }
    const result = await fn(manager)
    if (failCommit && !sqlTransaction) throw new Error("commit failed")
    if (sqlTransaction) committed.stock = staged.stock
    else committed = staged
    return result
  }
  const repository = { transaction, getFreshManager: () => ({}), serialize: async (data: any) => data }
  const updates = jest.fn(async (data: any, context: any) => {
    expect(locked).toBe(true)
    state(context).stock = Number(data.stocked_quantity)
    context.messageAggregator.saveRawMessageData({ eventName: "inventory.inventory-level.updated", source: "inventory", object: "inventory_level", action: "updated", data: { id: "level" } })
    return data
  })
  const inventory = new InventoryModuleService({
    baseRepository: repository,
    inventoryLevelService: { list: async (_filter: any, _config: any, context: any) => [{ id: "level", stocked_quantity: state(context).stock }], update: updates },
    inventoryItemService: {}, reservationItemService: {}, event_bus: { emit },
  } as never, {} as never)
  const ledger = { retrieveStockImport: async () => ({ location_id: "warehouse", preview: { plan: { rows: [{ inventory_item_id: "pool" }] } }, applied: undo ? { changes: [change] } : null }) }
  const db: any = { raw: rawFor(() => committed), transaction: async (fn: any) => {
    const staged = structuredClone(committed)
    const trx: any = { raw: rawFor(() => staged), transaction: async (fn: any) => fn(trx) }
    sqlTransaction = true
    try {
      const result = await fn(trx)
      if (failCommit) throw new Error("commit failed")
      committed = staged
      return result
    } finally { sqlTransaction = false }
  } }
  const scope: any = { resolve: (key: string) => key === "__pg_connection__" ? db : key === "inventoryLedger" ? ledger : key === "inventory" ? inventory : key === "event_bus" ? { emit } : { execute: async (keys: string[], fn: () => Promise<any>) => {
    expect(keys).toEqual(["stock-import-import", "pool"])
    locked = true
    try { return await fn() } finally { locked = false }
  } } }
  jest.mocked(prepareApply).mockImplementation(async (scoped) => {
    expect(locked).toBe(true)
    await scoped.resolve<any>("__pg_connection__").raw("claim")
    // Resolve staged state through the SQL adapter, as the real claim does.
    return { import_id: "import", location_id: "warehouse", changes: [change], skipped: [], warnings: [] }
  })
  jest.mocked(planImportRollback).mockResolvedValue({ changes: [change], items: [{ kind: "restore", inventory_item_id: "pool", location_id: "warehouse", sku: "flower-pool", label: "Flower", from: 896, to: 1792, adjustment: 896 }] })
  jest.mocked(settleItems).mockImplementation(async (scoped, _ids, context) => {
    await scoped.resolve<any>("__pg_connection__").raw("ledger", [context?.reason])
    return []
  })
  return { scope, updates, emit, setState: (next: Partial<State>) => Object.assign(committed, next), setRecord: (record: any) => { ledger.retrieveStockImport = async () => record }, forgetResult: (field: "applied" | "rollback") => { delete committed[field].result }, failEmit: (on: boolean) => { failEmit = on }, state: () => structuredClone(committed), failCommit: (on: boolean) => { failCommit = on }, failRecord: (on: boolean) => { failRecord = on } }
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(flushLedger).mockReset()
})

describe("atomic stock imports through Medusa inventory", () => {
  it("books both rows of a Make units run or none, while an ordinary import may skip a row", async () => {
    const skipped = [{ row: 2, reason: "Only 3 g can be removed now." }]
    const plan = async (scoped: any) => {
      await scoped.resolve("__pg_connection__").raw("claim")
      return { import_id: "import", location_id: "warehouse", changes: [change], skipped, warnings: [] }
    }
    const f = fixture()
    const before = f.state()
    jest.mocked(prepareApply).mockImplementation(plan as never)
    jest.mocked(assertBulkAverageUnmoved).mockResolvedValueOnce(true)
    await expect(applyLockedImport(f.scope, input)).rejects.toThrow("Nothing was changed, because the bulk and the finished units must be booked together. Only 3 g can be removed now.")
    expect(f.state()).toEqual(before)
    expect(f.updates).not.toHaveBeenCalled()
    await expect(applyLockedImport(f.scope, input)).resolves.toMatchObject({ applied: 1, skipped })
  })

  it("refuses a missing transaction connection with a Medusa error before undo writes", async () => {
    const f = fixture(true)
    const before = f.state()
    f.scope.resolve(Modules.INVENTORY).__container__.baseRepository.transaction = async (fn: any) =>
      fn({ getTransactionContext: () => undefined })

    await expect(rollbackLockedImport(f.scope, input)).rejects.toMatchObject({
      type: MedusaError.Types.UNEXPECTED_STATE,
      message: "The inventory transaction is missing its database connection.",
    })
    expect(f.state()).toEqual(before)
    expect(f.updates).not.toHaveBeenCalled()
  })

  it("flushes an unrecorded staff count before deciding whether a restock can be undone", async () => {
    const f = fixture(true)
    // Apply +5 over 10, then a staff count of 30 before its async attribution arrives.
    const added = { ...change, stock_unit: null, removal_reason: null, before: 10, after: 15, delta: 5 }
    f.setState({ stock: 30, ledger: [15] })
    f.setRecord({ status: "applied", location_id: "warehouse", preview: {}, applied: { changes: [added] } })
    const actual = jest.requireActual("../rollback-service") as typeof import("../rollback-service")
    jest.mocked(planImportRollback).mockImplementation(actual.planImportRollback)
    jest.mocked(flushLedger).mockImplementation(async (scope, ids, context) => {
      expect(ids).toEqual(["pool"])
      await settleItems(scope, ids, { source: "tool", ...context })
    })

    const result = await rollbackLockedImport(f.scope, input)

    expect(result.restored).toBe(0)
    expect(result.conflicts).toEqual([expect.objectContaining({ inventory_item_id: "pool", reason: "Stock is still settling or was changed; try again in a minute or adjust by hand." })])
    expect(f.state()).toMatchObject({ stock: 30, ledger: [15, 30], status: "applied" })
    expect(f.updates).not.toHaveBeenCalled()
    jest.mocked(flushLedger).mockReset()
  })
  it.each([false, true])("commits stock and records together, undo=%s", async (undo) => {
    const f = fixture(undo)
    const result = await (undo ? rollbackLockedImport(f.scope, input) : applyLockedImport(f.scope, input))
    expect(f.state()).toMatchObject({ stock: undo ? 1792 : 896, status: undo ? "rolled_back" : "applied", ledger: [undo ? 1792 : 896], recorded: true })
    expect(result.import_id).toBe("import")
    expect(f.updates).toHaveBeenCalledTimes(1)
    expect(settleItems).toHaveBeenCalledWith(expect.anything(), ["pool"], expect.objectContaining({
      reason: undo ? "restock_rollback" : "stock_removed",
      actor_id: "staff",
      import_id: "import",
      metadata: { stock_unit: "half_gram", removal_reason: "moved_to_wholesale" },
    }))
  })
  it.each([false, true])("rolls back a failure after adjustment without a second adjustment, undo=%s", async (undo) => {
    const f = fixture(undo)
    const before = f.state()
    f.failRecord(true)
    await expect(undo ? rollbackLockedImport(f.scope, input) : applyLockedImport(f.scope, input)).rejects.toThrow("recording failed")
    expect(f.state()).toEqual(before)
    expect(f.updates).toHaveBeenCalledTimes(1)
  })
  it.each([false, true])("rolls back a commit failure and permits exactly one retry, undo=%s", async (undo) => {
    const f = fixture(undo)
    const before = f.state()
    f.failCommit(true)
    await expect(undo ? rollbackLockedImport(f.scope, input) : applyLockedImport(f.scope, input)).rejects.toThrow("commit failed")
    expect(f.state()).toEqual(before)
    f.failCommit(false)
    await (undo ? rollbackLockedImport(f.scope, input) : applyLockedImport(f.scope, input))
    expect(f.state().stock).toBe(undo ? 1792 : 896)
    expect(f.state().ledger).toEqual([undo ? 1792 : 896])
  })
  it("does not adjust when fresh validation fails", async () => {
    const f = fixture()
    jest.mocked(prepareApply).mockRejectedValueOnce(new Error("Reserved stock changed"))
    await expect(applyLockedImport(f.scope, input)).rejects.toThrow("Reserved stock changed")
    expect(f.updates).not.toHaveBeenCalled()
  })
})


it.each([false, true])("keeps committed results and durable events when publishing fails, recovers independently, undo=%s", async (undo) => {
  const f = fixture(undo)
  f.failEmit(true)
  const run = () => undo ? rollbackLockedImport(f.scope, input) : applyLockedImport(f.scope, input)
  const result = await run()
  const column = undo ? "rollback" : "applied"
  expect(f.state()[column].event_delivery.pending).toBe(true)
  expect(await run()).toEqual(result)
  expect(f.updates).toHaveBeenCalledTimes(1)
  expect(f.state().ledger).toHaveLength(1)
  f.failEmit(false)
  await require("../event-delivery").deliverStockImportEvents(f.scope)
  expect(f.state()[column].event_delivery.pending).toBe(false)
  expect(f.emit).toHaveBeenLastCalledWith([expect.objectContaining({ name: "inventory.inventory-level.updated" })], { internal: true })
  const attempts = f.emit.mock.calls.length
  await require("../event-delivery").deliverStockImportEvents(f.scope)
  expect(f.emit).toHaveBeenCalledTimes(attempts)
  expect(await run()).toEqual(result)
  expect(f.updates).toHaveBeenCalledTimes(1)
})


it.each([false, true])("replays the saved outcome of imports committed before result envelopes existed, undo=%s", async (undo) => {
  const f = fixture(undo)
  const run = () => undo ? rollbackLockedImport(f.scope, input) : applyLockedImport(f.scope, input)
  const result = await run()
  f.forgetResult(undo ? "rollback" : "applied")
  expect(await run()).toEqual(result)
  expect(f.updates).toHaveBeenCalledTimes(1)
  expect(f.state().ledger).toHaveLength(1)
})


describe("receiving notes from parsed rows through ledger writes", () => {
  it.each(["add", "set"] as const)("preserves a selected %s note and ignores dropped rows for grams and packs", async (mode) => {
    for (const stockUnit of ["half_gram", null] as const) {
      const f = fixture()
      const item = { inventory_item_id: "pool", sku: "flower-pool", title: "Stock", stock_unit: stockUnit, stocked: 1792, reserved: 0, variants: [] }
      const rows = parseRestockGrid([["sku", "quantity", "mode", "note"],
        [item.sku, stockUnit ? "500 g" : "500", mode, "  Selected stock note  "],
        [item.sku, stockUnit ? "1 g" : "1", "add", "Dropped note"],
      ]).rows
      f.setRecord({ location_id: "warehouse", mode, preview: { rows, plan: planRestock(rows, { items: [item] }, mode) } })
      jest.mocked(catalog.loadCatalogIndex).mockResolvedValue({ items: [item] })
      const actual = jest.requireActual("../service") as typeof import("../service")
      jest.mocked(prepareApply).mockImplementation((scope, selected) => actual.prepareApply(scope, selected, {
        plan: actual.planApply, status: async () => "previewed", flush: async () => undefined,
        claim: async (scoped) => { await scoped.resolve<any>("__pg_connection__").raw("claim") },
      }))
      await applyLockedImport(f.scope, input)
      expect(settleItems).toHaveBeenLastCalledWith(expect.anything(), ["pool"], expect.objectContaining({ reason: "restock_import", note: "Selected stock note" }))
      expect(f.state().applied.changes[0].note).toBe("Selected stock note")
    }
  })
  it("preserves every selected combined receiving note in row order without truncating", async () => {
    const f = fixture()
    const item = { inventory_item_id: "pool", sku: "flower-pool", title: "Stock", stocked: 1792, reserved: 0, variants: [] }
    const first = "A".repeat(500)
    const last = "B".repeat(500)
    const rows = parseRestockGrid([["sku", "quantity", "mode", "note"],
      [item.sku, "1", "add", first], [item.sku, "2", "add", ""],
      [item.sku, "3", "add", last], [item.sku, "4", "add", "Dropped note"],
    ]).rows
    f.setRecord({ location_id: "warehouse", mode: "add", preview: { rows, plan: planRestock(rows, { items: [item] }, "add") } })
    jest.mocked(catalog.loadCatalogIndex).mockResolvedValue({ items: [item] })
    const actual = jest.requireActual("../service") as typeof import("../service")
    jest.mocked(prepareApply).mockImplementation((scope, selected) => actual.prepareApply(scope, selected, {
      plan: actual.planApply, status: async () => "previewed", flush: async () => undefined,
      claim: async (scoped) => { await scoped.resolve<any>("__pg_connection__").raw("claim") },
    }))
    await applyLockedImport(f.scope, { ...input, rows: [2, 3, 4] })
    expect(settleItems).toHaveBeenLastCalledWith(expect.anything(), ["pool"], expect.objectContaining({ note: `Row 2: ${first}\nRow 4: ${last}` }))
  })
})
