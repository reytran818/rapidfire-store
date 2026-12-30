import { GET as screenStages } from "../../../api/admin/staff/orders/stages/route"
import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../__tests__/pglite"
import { isOrderPaid } from "../../../modules/cashapp-payment/lib/fulfillment-guard"
import { loadOrderStages, summarizeStages } from "../stages"

const STAGE_SCHEMA = `
      create table "order" (id text primary key, display_id integer, custom_display_id text, created_at timestamptz,
        status text, version integer, deleted_at timestamptz, is_draft_order boolean, metadata jsonb);
      create table order_item (order_id text, version integer, deleted_at timestamptz, quantity numeric, fulfilled_quantity numeric);
      create table order_summary (order_id text, version integer, deleted_at timestamptz, totals jsonb);
      create table payment_collection (id text primary key, deleted_at timestamptz);
      create table order_payment_collection (order_id text, payment_collection_id text, deleted_at timestamptz);
      create table payment (payment_collection_id text, provider_id text, amount numeric, raw_amount jsonb,
        captured_at timestamptz, canceled_at timestamptz, deleted_at timestamptz, created_at timestamptz, id text, metadata jsonb);
      create table capture (payment_id text, amount numeric, raw_amount jsonb, deleted_at timestamptz);
      create table refund (payment_id text, amount numeric, raw_amount jsonb, deleted_at timestamptz, id text, metadata jsonb);
      create table fulfillment (id text primary key, shipped_at timestamptz, canceled_at timestamptz, deleted_at timestamptz);
      create table order_fulfillment (order_id text, fulfillment_id text, deleted_at timestamptz);
      create index on order_item (order_id);
      create index on order_summary (order_id, version);
      create index on order_payment_collection (order_id);
      create index on payment (payment_collection_id);
      create index on order_fulfillment (order_id);
`

const now = new Date("2026-03-10T12:00:00Z")
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString()

type F = {
  id: string
  total: number
  placedHoursAgo: number
  paidHoursAgo?: number
  provider?: string
  captured?: boolean
  status?: string
  legacy?: boolean
  unitsLeft: number
  fulfillments?: Array<{ shipped?: boolean; canceled?: boolean }>
}

const fixtures: F[] = [
  { id: "unpaid_cashapp", total: 20, placedHoursAgo: 80, provider: "pp_cashapp_default", unitsLeft: 2 },
  { id: "crypto_uncaptured", total: 20, placedHoursAgo: 30, provider: "pp_crypto_default", unitsLeft: 2 },
  { id: "paid_new", total: 20, placedHoursAgo: 3, paidHoursAgo: 2, captured: true, unitsLeft: 2 },
  { id: "paid_old", total: 20, placedHoursAgo: 60, paidHoursAgo: 50, captured: true, unitsLeft: 2 },
  { id: "packed_old", total: 20, placedHoursAgo: 90, paidHoursAgo: 40, captured: true, unitsLeft: 0, fulfillments: [{}] },
  { id: "packed_new", total: 20, placedHoursAgo: 9, paidHoursAgo: 5, captured: true, unitsLeft: 0, fulfillments: [{}] },
  { id: "shipped", total: 20, placedHoursAgo: 100, paidHoursAgo: 99, captured: true, unitsLeft: 0, fulfillments: [{ shipped: true }] },
  { id: "partly_packed_old", total: 20, placedHoursAgo: 70, paidHoursAgo: 60, captured: true, unitsLeft: 1, fulfillments: [{}] },
  { id: "canceled", total: 20, placedHoursAgo: 70, paidHoursAgo: 60, captured: true, unitsLeft: 2, status: "canceled" },
  { id: "imported", total: 20, placedHoursAgo: 70, paidHoursAgo: 60, captured: true, unitsLeft: 2, legacy: true },
  { id: "free_old", total: 0, placedHoursAgo: 48, unitsLeft: 1 },
]

describe("order stages (audit F5, F6)", () => {
  let pg: PGlite
  const db = {
    raw: async (sql: string, bindings: readonly unknown[] = []) => {
      let index = 0
      return pg.query(sql.replace(/\?/g, () => `$${++index}`), [...bindings])
    },
    transaction: async () => { throw new Error("unused") },
  }

  // Only the boot gets the PGlite limit; the setup after it keeps its own.
  beforeAll(async () => {
    pg = await newPGlite()
  }, PGLITE_TIMEOUT_MS)
  beforeAll(async () => {
    await pg.exec(STAGE_SCHEMA)
    let n = 0
    for (const f of fixtures) {
      n += 1
      const legacy = f.legacy ? "L-" + n : null
      await pg.query(`insert into "order" values ($1,$2,$3,$4,$5,1,null,false,$6)`, [
        f.id, n, legacy, hoursAgo(f.placedHoursAgo), f.status ?? "pending",
        f.legacy ? { legacy_order_number: legacy, legacy_order_id: "x" } : {},
      ])
      await pg.query("insert into order_item values ($1,1,null,2,$2)", [f.id, 2 - f.unitsLeft])
      await pg.query("insert into order_summary values ($1,1,null,$2)", [f.id, { original_order_total: f.total, current_order_total: f.total }])
      await pg.query("insert into payment_collection values ($1,null)", [f.id])
      await pg.query("insert into order_payment_collection values ($1,$1,null)", [f.id])
      if (f.provider || f.captured) {
        await pg.query("insert into payment values ($1,$2,$3,null,$4,null,null,$5)", [
          f.id, f.provider ?? "pp_octopay_native", f.total,
          f.captured ? hoursAgo(f.paidHoursAgo ?? 0) : null, hoursAgo(f.placedHoursAgo),
        ])
      }
      for (const [i, ff] of (f.fulfillments ?? []).entries()) {
        await pg.query("insert into fulfillment values ($1,$2,$3,null)", [`${f.id}_f${i}`, ff.shipped ? hoursAgo(1) : null, ff.canceled ? hoursAgo(1) : null])
        await pg.query("insert into order_fulfillment values ($1,$2,null)", [f.id, `${f.id}_f${i}`])
      }
    }
  }, 30000)

  afterAll(async () => { await pg?.close() })

  it("puts every open order in exactly one stage and leaves out canceled and imported orders", async () => {
    const { orders, shipped_count } = await loadOrderStages(db, { now, lateHours: 24 })
    expect(shipped_count).toBe(1)
    const stage = Object.fromEntries(orders.map((o) => [o.id, o.stage]))
    expect(stage).toEqual({
      unpaid_cashapp: "awaiting_payment",
      crypto_uncaptured: "awaiting_payment",
      paid_new: "paid_unpacked",
      paid_old: "paid_unpacked",
      packed_old: "packed_unshipped",
      packed_new: "packed_unshipped",
      partly_packed_old: "paid_unpacked",
      free_old: "paid_unpacked",
    })
  })

  it("late = paid, not shipped, and paid more than the threshold ago (hours from payment, from placement for a free order)", async () => {
    const { orders } = await loadOrderStages(db, { now, lateHours: 24 })
    expect(orders.filter((o) => o.late).map((o) => o.id).sort()).toEqual(["free_old", "packed_old", "paid_old", "partly_packed_old"])
    const none = await loadOrderStages(db, { now, lateHours: 200 })
    expect(none.orders.some((o) => o.late)).toBe(false)
  })

  it("summarises counts, awaiting payment by provider, and lists late orders oldest first with ids and numbers only", async () => {
    const result = await loadOrderStages(db, { now, lateHours: 24 })
    const summary = summarizeStages(result.orders, result.shipped_count)
    expect(summary.counts).toEqual({ awaiting_payment: 2, paid_unpacked: 4, packed_unshipped: 2, shipped: 1, late: 4 })
    expect(summary.awaiting_by_provider).toEqual({ pp_cashapp_default: 1, pp_crypto_default: 1 })
    expect(summary.late.map((o) => o.id)).toEqual(["partly_packed_old", "paid_old", "free_old", "packed_old"])
    expect(Object.keys(summary.late[0]).sort()).toEqual(["hours_waiting", "id", "number", "paid_at", "placed_at", "stage"])
    const hours = summary.late.map((o) => o.hours_waiting)
    expect([...hours].sort((a, b) => b - a)).toEqual(hours)
  })
})

describe("order stage list cap (review finding 1)", () => {
  // Only the boot gets the PGlite limit; the test keeps its own.
  let pg: PGlite
  beforeAll(async () => { pg = await newPGlite() }, PGLITE_TIMEOUT_MS)
  it("leaves finished (shipped) orders out of the capped read so the newest open orders are never cut off, and counts them apart", async () => {
    await pg.exec(STAGE_SCHEMA)
    // 5000 old shipped orders, then one newer unpaid order and one newer paid unpacked order.
    await pg.exec(`
      insert into "order" select 'old_' || g, g, null, '2026-01-01'::timestamptz + (g || ' minutes')::interval, 'pending', 1, null, false, '{}' from generate_series(1, 5000) g;
      insert into order_item select 'old_' || g, 1, null, 1, 1 from generate_series(1, 5000) g;
      insert into order_summary select 'old_' || g, 1, null, '{"original_order_total": 20}'::jsonb from generate_series(1, 5000) g;
      insert into payment_collection select 'old_' || g, null from generate_series(1, 5000) g;
      insert into order_payment_collection select 'old_' || g, 'old_' || g, null from generate_series(1, 5000) g;
      insert into payment select 'old_' || g, 'pp_cashapp_default', 20, null, now(), null, null, now() from generate_series(1, 5000) g;
      insert into fulfillment select 'old_f_' || g, '2026-02-01', null, null from generate_series(1, 5000) g;
      insert into order_fulfillment select 'old_' || g, 'old_f_' || g, null from generate_series(1, 5000) g;
      insert into "order" values ('new_unpaid', 5002, null, '2026-03-01', 'pending', 1, null, false, '{}'), ('new_paid', 5001, null, '2026-03-02', 'pending', 1, null, false, '{}');
      insert into order_item values ('new_unpaid', 1, null, 1, 0), ('new_paid', 1, null, 1, 0);
      insert into order_summary values ('new_unpaid', 1, null, '{"original_order_total": 20}'), ('new_paid', 1, null, '{"original_order_total": 20}');
      insert into payment_collection values ('new_unpaid', null), ('new_paid', null);
      insert into order_payment_collection values ('new_unpaid', 'new_unpaid', null), ('new_paid', 'new_paid', null);
      insert into payment values ('new_unpaid', 'pp_cashapp_default', 20, null, null, null, null, now()), ('new_paid', 'pp_cashapp_default', 20, null, '2026-03-02', null, null, now());
    `)
    type PlanNode = Record<string, unknown> & { Plans?: PlanNode[] }
    const rowVisits = (node: PlanNode): number => Math.max(
      (Number(node["Actual Rows"] ?? 0) + Number(node["Rows Removed by Filter"] ?? 0) + Number(node["Rows Removed by Join Filter"] ?? 0)) * Number(node["Actual Loops"] ?? 0),
      ...(node.Plans ?? []).map(rowVisits)
    )
    let maxRowVisits = 0
    const db = {
      raw: async (sql: string, bindings: readonly unknown[] = []) => {
        let index = 0
        const query = sql.replace(/\?/g, () => `$${++index}`)
        const explained = await pg.query<{ "QUERY PLAN": Array<{ Plan: PlanNode }> }>(`explain (analyze, timing off, format json) ${query}`, [...bindings])
        const plan = explained.rows[0]["QUERY PLAN"][0].Plan
        maxRowVisits = Math.max(maxRowVisits, rowVisits(plan))
        return pg.query(query, [...bindings])
      },
      transaction: async () => { throw new Error("unused") },
    }
    // Ignored uncaptured rows must not bring finished orders back inside the cap.
    await pg.exec(`
      insert into payment select 'old_' || g, 'pp_cashapp_default', 0, null, null, null, null, now() from generate_series(1, 5000) g;
      insert into payment select 'old_' || g, 'pp_cashapp_default', 20, '{"value":"0"}'::jsonb, null, null, null, now() from generate_series(1, 5000) g;
      insert into payment_collection values ('deleted_collection', now());
      insert into order_payment_collection select 'old_' || g, 'deleted_collection', null from generate_series(1, 5000) g;
      insert into payment values ('deleted_collection', 'pp_cashapp_default', 20, null, null, null, null, now());
    `)
    await pg.exec("alter table fulfillment add column created_at timestamptz")
    const res = { json: jest.fn() }
    jest.useFakeTimers({ now, doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "hrtime"] })
    try {
      await screenStages({ query: {}, scope: { resolve: () => db } } as never, res as never)
    } finally {
      jest.useRealTimers()
    }
    const screen = res.json.mock.calls[0][0]
    expect(screen.counts?.paid_unpacked ?? screen.stages?.find((s: { stage: string }) => s.stage === "paid_not_fulfilled")?.count).toBe(1)
    expect(screen.late.map((o: { id: string }) => o.id)).toContain("new_paid")
    expect(screen.truncated).toBe(false)
    const result = await loadOrderStages(db, { now })
    expect(result.truncated).toBe(false)
    expect(result.orders.map((o) => o.id).sort()).toEqual(["new_paid", "new_unpaid"])
    expect(result.shipped_count).toBe(5000)
    expect(summarizeStages(result.orders, result.shipped_count).counts.shipped).toBe(5000)
    // A per-order scan of all payment facts is quadratic even when finished orders leave the result cap.
    // Count actual row visits, including filtered rows, rather than asserting SQL text or elapsed time.
    expect(maxRowVisits).toBeLessThan(100_000)
    await pg.close()
  }, 60000)
})

describe("order stages for given ids (packing list, audit F4)", () => {
  // Only the boot gets the PGlite limit; the test keeps its own.
  let pg: PGlite
  beforeAll(async () => { pg = await newPGlite() }, PGLITE_TIMEOUT_MS)
  it("each order carries the guard's paid flag and its status; ids that are not open orders are simply absent", async () => {
    await pg.exec(STAGE_SCHEMA)
    for (const [i, id, status, captured] of [[1, "a_paid", "pending", true], [2, "b_unpaid", "pending", false], [3, "c_canceled", "canceled", true]] as const) {
      await pg.query(`insert into "order" values ($1,$2,null,$3,$4,1,null,false,'{}')`, [id, i, now.toISOString(), status])
      await pg.query("insert into order_item values ($1,1,null,1,0)", [id])
      await pg.query("insert into order_summary values ($1,1,null,$2)", [id, { original_order_total: 20 }])
      await pg.query("insert into payment_collection values ($1,null)", [id])
      await pg.query("insert into order_payment_collection values ($1,$1,null)", [id])
      await pg.query("insert into payment values ($1,'pp_cashapp_default',20,null,$2,null,null,$3)", [id, captured ? now.toISOString() : null, now.toISOString()])
    }
    const db = {
      raw: async (sql: string, bindings: readonly unknown[] = []) => {
        let index = 0
        return pg.query(sql.replace(/\?/g, () => `$${++index}`), [...bindings])
      },
      transaction: async () => { throw new Error("unused") },
    }
    await pg.query(`insert into "order" values ('d_completed', 4, null, $1, 'completed', 1, null, false, '{}')`, [now.toISOString()])
    await pg.query("insert into order_item values ('d_completed', 1, null, 1, 0)")
    await pg.query("insert into order_summary values ('d_completed', 1, null, $1)", [{ original_order_total: 20 }])
    await pg.query("insert into payment_collection values ('d_completed', null)")
    await pg.query("insert into order_payment_collection values ('d_completed', 'd_completed', null)")
    await pg.query("insert into payment values ('d_completed','pp_cashapp_default',20,null,$1,null,null,$1)", [now.toISOString()])
    const { orders } = await loadOrderStages(db, { now, orderIds: ["a_paid", "b_unpaid", "c_canceled", "d_completed", "nope"] })
    expect(orders.map((o) => [o.id, o.paid, o.order_status])).toEqual([["a_paid", true, "pending"], ["b_unpaid", false, "pending"], ["d_completed", true, "completed"]])
    await pg.close()
  }, 30000)
})

describe("stage SQL paid-filter parity (review finding 2)", () => {
  // Only the boot gets the PGlite limit; the test keeps its own.
  let pg: PGlite
  beforeAll(async () => { pg = await newPGlite() }, PGLITE_TIMEOUT_MS)
  it("uses the guard's live positive payments for membership, counts and capture timestamps", async () => {
    try {
      await pg.exec(STAGE_SCHEMA)
      const cases = [
        { id: "zero_capture", amount: 0, captured: true, want: false },
        { id: "negative_capture", amount: -20, captured: true, want: false },
        { id: "raw_zero_capture", amount: 20, raw: { value: "0" }, captured: true, want: false },
        { id: "raw_positive_capture", amount: 0, raw: { value: "20" }, captured: true, want: true },
        { id: "raw_null_value", amount: 20, raw: { value: null }, captured: true, want: false },
        { id: "raw_json_null", amount: 20, raw: null, captured: true, want: true },
        { id: "raw_zero_uncaptured", amount: 20, raw: { value: "0" }, captured: false, extraCapture: true, want: true },
        { id: "raw_positive_uncaptured", amount: 0, raw: { value: "20" }, captured: false, extraCapture: true, want: false },
        { id: "zero_uncaptured", amount: 0, captured: false, extraCapture: true, want: true },
        { id: "deleted_collection", amount: 20, captured: true, deletedCollection: true, want: false },
        { id: "deleted_payment", amount: 20, captured: true, deletedPayment: true, want: false },
        { id: "deleted_link", amount: 20, captured: true, deletedLink: true, want: false },
        { id: "canceled_payment", amount: 20, captured: true, canceled: true, want: false },
        { id: "free", total: 0, amount: 0, captured: true, want: true },
        { id: "free_uncaptured", total: 0, amount: 20, captured: false, want: false },
        { id: "negative_total", total: -1, amount: 0, captured: true, want: false },
        { id: "missing_total", total: null, amount: 0, captured: true, want: false },
        { id: "native_custom_number", customNumber: "CUSTOM", amount: 0, captured: false, want: false },
        { id: "empty_legacy_id", customNumber: "CUSTOM", metadata: { legacy_order_number: "CUSTOM", legacy_order_id: "" }, amount: 0, captured: false, want: false },
      ]
      const capturedAt = "2026-03-01T00:00:00.000Z"
      const ignoredAt = "2026-03-09T00:00:00.000Z"
      for (const [i, f] of cases.entries()) {
        const total = "total" in f ? f.total : 20
        await pg.query(`insert into "order" values ($1,$2,$3,$4,'pending',1,null,false,$5)`, [f.id, i, f.customNumber ?? null, hoursAgo(100), f.metadata ?? {}])
        await pg.query("insert into order_item values ($1,1,null,1,1)", [f.id])
        await pg.query("insert into order_summary values ($1,1,null,$2)", [f.id, { original_order_total: total }])
        await pg.query("insert into payment_collection values ($1,$2)", [f.id, f.deletedCollection ? ignoredAt : null])
        await pg.query("insert into order_payment_collection values ($1,$1,$2)", [f.id, f.deletedLink ? ignoredAt : null])
        const payment = { provider_id: "pp_cashapp_default", amount: f.amount, raw_amount: f.raw, captured_at: f.captured ? capturedAt : null, canceled_at: f.canceled ? ignoredAt : null }
        await pg.query("insert into payment values ($1,$2,$3,$4,$5,$6,$7,$8)", [f.id, payment.provider_id, f.amount, f.raw === undefined ? null : JSON.stringify(f.raw), payment.captured_at, payment.canceled_at, f.deletedPayment ? ignoredAt : null, hoursAgo(100)])
        const livePayments = f.deletedCollection || f.deletedPayment || f.deletedLink ? [] : [payment]
        if (f.extraCapture) {
          await pg.query("insert into payment values ($1,'pp_cashapp_default',20,null,$2,null,null,$2)", [f.id, capturedAt])
          livePayments.push({ provider_id: "pp_cashapp_default", amount: 20, raw_amount: undefined, captured_at: capturedAt, canceled_at: null })
        }
        expect(isOrderPaid({ total, payment_collections: [{ payments: livePayments }] })).toBe(f.want)
        // A later captured zero payment is never the start of the packing wait.
        await pg.query("insert into payment values ($1,'pp_cashapp_default',0,null,$2,null,null,$2)", [f.id, ignoredAt])
      }
      const db = {
        raw: async (sql: string, bindings: readonly unknown[] = []) => {
          let index = 0
          return pg.query(sql.replace(/\?/g, () => `$${++index}`), [...bindings])
        },
        transaction: async () => { throw new Error("unused") },
      }
      const result = await loadOrderStages(db, { now })
      expect(result.orders.map((o) => o.id).sort()).toEqual(cases.filter((f) => !f.want).map((f) => f.id).sort())
      expect(result.shipped_count).toBe(cases.filter((f) => f.want).length)
      const byId = await loadOrderStages(db, { now, orderIds: cases.map((f) => f.id) })
      for (const f of cases) {
        const row = byId.orders.find((o) => o.id === f.id)!
        expect(row.paid).toBe(f.want)
        expect(row.stage).toBe(f.want ? "shipped" : "awaiting_payment")
        const hasCapture = f.extraCapture || (f.captured && f.want && f.id !== "free")
        expect(row.paid_at).toBe(hasCapture ? capturedAt : null)
      }
    } finally {
      await pg.close()
    }
  }, 60000)
})


describe("awaiting-payment provider classification", () => {
  // Only the boot gets the PGlite limit; the test keeps its own.
  let pg: PGlite
  beforeAll(async () => { pg = await newPGlite() }, PGLITE_TIMEOUT_MS)
  it("ignores newer ineligible attempts, orders eligible rails deterministically and falls back to none", async () => {
    try {
      await pg.exec(STAGE_SCHEMA)
      const ids = ["canceled", "captured", "zero", "raw_zero", "combined", "tie", "newest", "missing", "null_date", "no_payments"]
      for (const [i, id] of ids.entries()) {
        await pg.query(`insert into "order" values ($1,$2,null,$3,'pending',1,null,false,'{}')`, [id, i, hoursAgo(80)])
        await pg.query("insert into order_item values ($1,1,null,1,0)", [id])
        await pg.query("insert into order_summary values ($1,1,null,$2)", [id, { original_order_total: 20 }])
        await pg.query("insert into payment_collection values ($1,null)", [id])
        await pg.query("insert into order_payment_collection values ($1,$1,null)", [id])
        if (!["missing", "tie", "no_payments"].includes(id)) {
          await pg.query("insert into payment values ($1,'pp_cashapp_default',20,null,null,null,null,$2)", [id, hoursAgo(70)])
        }
      }
      for (const id of ["canceled", "combined", "missing"]) {
        await pg.query("insert into payment values ($1,'pp_crypto_default',20,null,null,$2,null,$2)", [id, hoursAgo(60)])
      }
      for (const id of ["captured", "combined"]) {
        await pg.query("insert into payment values ($1,'pp_octopay_native',20,null,$2,null,null,$2)", [id, hoursAgo(50)])
      }
      for (const id of ["zero", "combined"]) {
        await pg.query("insert into payment values ($1,'pp_system_default',0,null,null,null,null,$2)", [id, hoursAgo(40)])
      }
      for (const id of ["raw_zero", "combined"]) {
        await pg.query(`insert into payment values ($1,'pp_crypto_default',20,'{"value":"0"}',null,null,null,$2)`, [id, hoursAgo(30)])
      }
      // Equal creation times choose the provider in ascending order, regardless of insertion order.
      await pg.query("insert into payment values ('tie','pp_crypto_default',20,null,null,null,null,$1), ('tie','pp_cashapp_default',20,null,null,null,null,$1)", [hoursAgo(70)])
      await pg.query("insert into payment values ('newest','pp_crypto_default',20,null,null,null,null,$1)", [hoursAgo(20)])
      // An undated eligible attempt sorts after a dated one, even with an earlier provider id.
      await pg.query("insert into payment values ('null_date','pp_aaa_default',20,null,null,null,null,null)")
      const db = {
        raw: async (sql: string, bindings: readonly unknown[] = []) => {
          let index = 0
          return pg.query(sql.replace(/\?/g, () => `$${++index}`), [...bindings])
        },
        transaction: async () => { throw new Error("unused") },
      }
      for (const options of [{ now }, { now, orderIds: ids }]) {
        const result = await loadOrderStages(db, options)
        expect(result.orders.every((o) => !o.paid && o.stage === "awaiting_payment")).toBe(true)
        expect(Object.fromEntries(result.orders.map((o) => [o.id, o.provider_id]))).toEqual({
          canceled: "pp_cashapp_default", captured: "pp_cashapp_default", zero: "pp_cashapp_default",
          raw_zero: "pp_cashapp_default", combined: "pp_cashapp_default", tie: "pp_cashapp_default",
          newest: "pp_crypto_default", missing: null, null_date: "pp_cashapp_default", no_payments: null,
        })
        expect(summarizeStages(result.orders).awaiting_by_provider).toEqual({ pp_cashapp_default: 7, pp_crypto_default: 1, none: 2 })
      }
    } finally {
      await pg.close()
    }
  }, 60000)
})
