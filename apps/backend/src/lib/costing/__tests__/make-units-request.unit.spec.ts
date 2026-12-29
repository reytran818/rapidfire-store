import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../__tests__/pglite"
import { makeUnits } from "../make-units"

// One press of "Make units" is one run, however often it arrives. The runs and imports are real rows in Postgres; what the
// apply does to them is decided by each test.
const apply = jest.fn()
jest.mock("../../../workflows/inventory-ops/stock-import", () => ({ applyStockImportWorkflow: () => ({ run: (a: unknown) => apply(a) }), rollbackStockImportWorkflow: jest.fn() }))
jest.mock("../snapshot", () => ({ loadMaterials: async () => new Map() }))
let mockImports = 0
jest.mock("../../inventory/restock/service", () => ({
  createPreview: async (scope: any) => {
    const id = `imp_${++mockImports}`
    await scope.resolve("db").raw("insert into stock_import (id, status) values (?, 'previewed')", [id])
    return { import: { id }, plan: { rows: [] } }
  },
}))
jest.mock("../../inventory/settle", () => ({ dbOf: (scope: any) => scope.resolve("db") }))
jest.mock("../store", () => {
  let n = 0
  return { ...jest.requireActual("../store"), newId: (prefix: string) => `${prefix}_${++n}`, loadAverages: async () => new Map([["bulk", { value_micro: 100_000_000, units: 100, last_supplier: null }]]) }
})

let sql: PGlite
let scope: any
const rows = async (statement: string) => (await sql.query(statement)).rows as any[]
const input = { pool_inventory_item_id: "pool", bulk_inventory_item_id: "bulk", quantity: 10, bulk_grams_per_unit: 1, materials: [], labour_micro: null, actor_id: "staff", request_id: "request_1" }

beforeAll(async () => { sql = await newPGlite() }, PGLITE_TIMEOUT_MS)
afterAll(() => sql.close())
beforeEach(async () => {
  await sql.exec(`
    drop table if exists inventory_item, stock_import, cost_production;
    create table inventory_item (id text, sku text, metadata jsonb, deleted_at timestamptz);
    create table stock_import (id text, status text, updated_at timestamptz, deleted_at timestamptz);
    create table cost_production (id text primary key, bulk_inventory_item_id text, pool_inventory_item_id text, quantity int, bulk_half_grams int, total_micro numeric,
      raw_total_micro jsonb, parts jsonb, status text, actor_id text, created_at timestamptz default clock_timestamp(), updated_at timestamptz, deleted_at timestamptz);
    insert into inventory_item values ('bulk', 'flower-pool', '{"stock_unit":"half_gram"}'), ('pool', 'preroll-pool', '{}');
  `)
  const db = { raw: (statement: string, bindings: unknown[] = []) => { let n = 0; return sql.query(statement.replace(/\?/g, () => `$${++n}`), [...bindings]) } }
  let queue: Promise<unknown> = Promise.resolve()
  const locking = { execute: (_key: string, job: () => Promise<unknown>) => { const run = queue.then(job, job); queue = run.catch(() => undefined); return run } }
  scope = { resolve: (key: string) => (key === "db" ? db : locking) }
  apply.mockReset().mockImplementation(async ({ input }: any) => { await db.raw("update stock_import set status = 'applied' where id = ?", [input.import_id]) })
})

it("answers the same request with the same run, also when both arrive together", async () => {
  const [first, second] = await Promise.all([makeUnits(scope, input), makeUnits(scope, input)])
  expect(first).not.toHaveProperty("repeated")
  expect(second).toEqual({ ...first, repeated: true })
  expect(await makeUnits(scope, input)).toEqual({ ...first, repeated: true })
  expect(apply).toHaveBeenCalledTimes(1)
  expect(await rows("select * from cost_production")).toHaveLength(1)
})

it("makes the units again for another request, and for one without an id", async () => {
  await makeUnits(scope, input)
  await makeUnits(scope, { ...input, request_id: "request_2" })
  await makeUnits(scope, { ...input, request_id: null })
  await makeUnits(scope, { ...input, request_id: null })
  expect(apply).toHaveBeenCalledTimes(4)
})

it("refuses an id that comes back with other numbers", async () => {
  await makeUnits(scope, input)
  await expect(makeUnits(scope, { ...input, quantity: 11 })).rejects.toThrow("These numbers were changed after the units were sent.")
  expect(apply).toHaveBeenCalledTimes(1)
})

it("starts again after a try that was refused", async () => {
  apply.mockRejectedValueOnce(new Error("Nothing was changed"))
  await expect(makeUnits(scope, input)).rejects.toThrow("Nothing was changed")
  await makeUnits(scope, input)
  expect(await rows("select status from stock_import where deleted_at is null")).toEqual([{ status: "applied" }])
  expect(await rows("select id from cost_production where deleted_at is null")).toHaveLength(1)
})

it("starts again after a server that stopped before the stock moved, and hides what it left", async () => {
  await makeUnits(scope, input)
  await sql.exec("update stock_import set status = 'previewed'")
  await makeUnits(scope, input)
  expect(await rows("select status, deleted_at is null as live from stock_import order by id")).toEqual(expect.arrayContaining([{ status: "previewed", live: false }, { status: "applied", live: true }]))
  expect(await rows("select id from cost_production where deleted_at is null")).toHaveLength(1)
})

it("can still be repeated when the server stops in the middle of hiding", async () => {
  await makeUnits(scope, input)
  await sql.exec("update stock_import set status = 'previewed'")
  const raw = scope.resolve("db").raw
  scope.resolve("db").raw = async (statement: string, bindings: unknown[]) => {
    if (statement.startsWith("update stock_import set deleted_at")) throw new Error("the server stopped")
    return raw(statement, bindings)
  }
  await expect(makeUnits(scope, input)).rejects.toThrow("the server stopped")
  scope.resolve("db").raw = raw
  await expect(makeUnits(scope, input)).resolves.toMatchObject({ quantity: 10 })
})

it("does not make undone units again", async () => {
  await makeUnits(scope, input)
  await sql.exec("update stock_import set status = 'rolled_back'; update cost_production set status = 'undone'")
  await expect(makeUnits(scope, input)).rejects.toThrow("already made and undone")
})
