import { snapshotDeliveryCost } from "../snapshot"

type Row = { id: string; override_cents: number | null; snapshot_at: Date | null; source: string; cost_cents?: number | null }

function fake(existing: Row | null, rules: Array<{ area: string | null; option_id: string | null; cost_cents: number }>) {
  const writes: Array<{ kind: string; args: unknown[] }> = []
  const raw = jest.fn(async (sql: string, args: unknown[] = []) => {
    const q = sql.replace(/\s+/g, " ").trim()
    if (q.startsWith("select id, override_cents")) return { rows: existing ? [existing] : [] }
    if (q.startsWith("select sm.shipping_option_id")) return { rows: [{ shipping_option_id: "so_std" }] }
    if (q.startsWith("select zip from delivery_hold")) return { rows: [] }
    if (q.startsWith("select area, option_id, cost_cents")) return { rows: rules }
    if (q.startsWith("update order_delivery_cost") || q.startsWith("insert into order_delivery_cost")) {
      writes.push({ kind: q.split(" ")[0], args })
      return { rows: [] }
    }
    throw new Error(`unexpected sql: ${q.slice(0, 50)}`)
  })
  return { db: { raw, transaction: async (fn: any) => fn({ raw }) } as any, writes }
}

describe("snapshotDeliveryCost", () => {
  it("records the default rule when the order ships", async () => {
    const f = fake(null, [{ area: null, option_id: null, cost_cents: 700 }])
    const r = await snapshotDeliveryCost(f.db, "order_1")
    expect(r).toMatchObject({ status: "written", resolution: { known: true, cost_cents: 700, source: "default" } })
    expect(f.writes[0].kind).toBe("insert")
  })

  it("keeps a recorded cost: a rule changed later does not move it", async () => {
    const f = fake({ id: "d1", override_cents: null, snapshot_at: new Date(), source: "default" }, [{ area: null, option_id: null, cost_cents: 999 }])
    expect(await snapshotDeliveryCost(f.db, "order_1")).toEqual({ status: "kept" })
    expect(f.writes).toHaveLength(0)
  })

  it("an 'unknown' snapshot is looked at again once a rule exists", async () => {
    const f = fake({ id: "d1", override_cents: null, snapshot_at: new Date(), source: "none" }, [{ area: null, option_id: null, cost_cents: 500 }])
    const r = await snapshotDeliveryCost(f.db, "order_1")
    expect(r).toMatchObject({ status: "written", resolution: { cost_cents: 500 } })
    expect(f.writes[0].kind).toBe("update")
  })

  it("no rule and no override stays unknown, never zero", async () => {
    const f = fake(null, [])
    const r = await snapshotDeliveryCost(f.db, "order_1")
    expect(r).toMatchObject({ status: "written", resolution: { known: false, cost_cents: null, source: "none" } })
  })

  it("an override wins over every rule", async () => {
    const f = fake({ id: "d1", override_cents: 1234, snapshot_at: null, source: "none" }, [{ area: null, option_id: null, cost_cents: 700 }])
    const r = await snapshotDeliveryCost(f.db, "order_1", { force: true })
    expect(r).toMatchObject({ resolution: { cost_cents: 1234, source: "override" } })
  })
})
