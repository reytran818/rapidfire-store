import { recordReceipts, undoReceipts } from "../store"

// A tiny in-memory stand-in for the three statements the store runs, matched by the start of the SQL.
function fakeDb() {
  const receipts: any[] = []
  let average: any = null
  const raw = jest.fn(async (sql: string, args: any[] = []) => {
    const q = sql.replace(/\s+/g, " ").trim()
    if (q.startsWith("select inventory_item_id, value_micro::text")) {
      return { rows: average ? [{ inventory_item_id: "i1", value_micro: String(average.value_micro), units: average.units, last_receipt_id: average.last_receipt_id, last_supplier: average.last_supplier }] : [] }
    }
    if (q.startsWith("insert into cost_average")) {
      average = { value_micro: Number(args[1]), units: args[3], last_receipt_id: args[4], last_supplier: args[5] ?? null }
      return { rows: [] }
    }
    if (q.startsWith("delete from cost_average")) {
      average = null
      return { rows: [] }
    }
    if (q.startsWith("insert into cost_receipt")) {
      receipts.push({ id: args[0], item: args[1], import_id: args[2], kind: args[4], costed: args[5], units: args[6], total: Number(args[7]), bv: args[9] === null ? null : Number(args[9]), bu: args[11], av: args[12] === null ? null : Number(args[12]), au: args[14], supplier: args[15], reverses_id: args[18] })
      return { rows: [] }
    }
    if (q.startsWith("select r.id, r.costed")) {
      const [importId, item] = args
      const undone = new Set(receipts.filter((r) => r.kind === "undo").map((r) => r.reverses_id))
      return { rows: receipts.filter((r) => r.import_id === importId && r.item === item && r.kind === "receipt" && !undone.has(r.id)).reverse().map((r) => ({ id: r.id, costed: r.costed, units: r.units, total_micro: String(r.total), bv: r.bv === null ? null : String(r.bv), before_units: r.bu, av: r.av === null ? null : String(r.av), after_units: r.au, supplier: r.supplier })) }
    }
    if (q.startsWith("select r2.id")) {
      const undone = new Set(receipts.filter((r) => r.kind === "undo").map((r) => r.reverses_id))
      const prev = receipts.filter((r) => r.kind === "receipt" && r.costed && r.id !== args[1] && !undone.has(r.id)).reverse()[0]
      return { rows: prev ? [{ id: prev.id, supplier: prev.supplier }] : [] }
    }
    throw new Error(`unexpected sql: ${q.slice(0, 60)}`)
  })
  return { db: { raw } as any, receipts, avg: () => average }
}

const lb = (dollars: number) => dollars * 100_000_000
const receive = (db: any, importId: string, before: number, units: number, total: number | null, supplier: string | null = null) =>
  recordReceipts(db, { import_id: importId, actor_id: "u", changes: [{ inventory_item_id: "i1", before, delta: units, cost: total === null ? { total_micro: 0, costed_units: 0, uncosted_units: units, supplier } : { total_micro: total, costed_units: units, uncosted_units: 0, supplier } }] })

describe("receipt records and undo", () => {
  it("two lots at different costs average, and undoing the second restores the first", async () => {
    const f = fakeDb()
    await receive(f.db, "imp1", 0, 896, lb(1800), "Farm A")
    expect(f.avg()).toMatchObject({ value_micro: lb(1800), units: 896 })
    await receive(f.db, "imp2", 896, 896, lb(2200), "Farm B")
    expect(f.avg()).toMatchObject({ value_micro: lb(4000), units: 1792, last_supplier: "Farm B" })
    const report = await undoReceipts(f.db, { import_id: "imp2", item_ids: ["i1"], actor_id: "u" })
    expect(report).toEqual({ undone: 1, kept: [] })
    expect(f.avg()).toMatchObject({ value_micro: lb(1800), units: 896 })
    expect(f.receipts.filter((r) => r.kind === "undo")).toHaveLength(1)
  })

  it("the supplier follows the newest costed receipt, and an undo brings the previous one back", async () => {
    const f = fakeDb()
    await receive(f.db, "imp1", 0, 10, 10 * 400_000_000, "Farm A")
    await receive(f.db, "imp2", 10, 10, 10 * 600_000_000, null)
    expect(f.avg().last_supplier).toBeNull()
    await undoReceipts(f.db, { import_id: "imp2", item_ids: ["i1"], actor_id: "u" })
    expect(f.avg().last_supplier).toBe("Farm A")
  })

  it("undoing the first lot while the second is averaged on top keeps the average and says so", async () => {
    const f = fakeDb()
    await receive(f.db, "imp1", 0, 896, lb(1800))
    await receive(f.db, "imp2", 896, 896, lb(2200))
    const report = await undoReceipts(f.db, { import_id: "imp1", item_ids: ["i1"], actor_id: "u" })
    expect(report.undone).toBe(0)
    expect(report.kept[0].reason).toMatch(/later receipt/)
    expect(f.avg()).toMatchObject({ value_micro: lb(4000), units: 1792 })
  })

  it("a receipt without a cost leaves the average alone and is recorded as cost unknown", async () => {
    const f = fakeDb()
    await receive(f.db, "imp1", 0, 10, 10 * 400_000_000)
    await receive(f.db, "imp2", 10, 5, null)
    expect(f.avg()).toMatchObject({ value_micro: 4_000_000_000, units: 10 })
    expect(f.receipts.find((r) => r.import_id === "imp2")).toMatchObject({ costed: false, units: 5 })
    const report = await undoReceipts(f.db, { import_id: "imp2", item_ids: ["i1"], actor_id: "u" })
    expect(report.undone).toBe(1)
    expect(f.avg()).toMatchObject({ value_micro: 4_000_000_000, units: 10 })
  })

  it("undoing the only costed receipt removes the average (cost unknown again)", async () => {
    const f = fakeDb()
    await receive(f.db, "imp1", 0, 10, 10 * 400_000_000)
    await undoReceipts(f.db, { import_id: "imp1", item_ids: ["i1"], actor_id: "u" })
    expect(f.avg()).toBeNull()
  })

  it("an undo is not applied twice", async () => {
    const f = fakeDb()
    await receive(f.db, "imp1", 0, 10, 10 * 400_000_000)
    await undoReceipts(f.db, { import_id: "imp1", item_ids: ["i1"], actor_id: "u" })
    const again = await undoReceipts(f.db, { import_id: "imp1", item_ids: ["i1"], actor_id: "u" })
    expect(again).toEqual({ undone: 0, kept: [] })
  })

  it("removals and non-adding changes write nothing", async () => {
    const f = fakeDb()
    const r = await recordReceipts(f.db, { import_id: "x", actor_id: null, changes: [{ inventory_item_id: "i1", before: 10, delta: -3, cost: null }] })
    expect(r).toEqual({ costed: 0, unknown: 0 })
    expect(f.db.raw).not.toHaveBeenCalled()
  })
})
