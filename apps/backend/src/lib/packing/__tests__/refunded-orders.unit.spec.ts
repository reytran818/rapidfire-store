import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../__tests__/pglite"
import { fulfillmentBlock, isFullyRefunded, isOrderReady, REFUNDED_FULFILLMENT_MESSAGE, requirePaidBeforeFulfillment, type GuardedPayment } from "../../../modules/cashapp-payment/lib/fulfillment-guard"
import { loadPackableOrders } from "../load"
import { loadOrderStages } from "../stages"
import { droppedReason, loadPackOrderStatuses } from "../status"

// An order refunded in full: the pure rule, and the SQL readers (pack list, printed list, stage report) must agree with it
// on the same synthetic rows. In-process PostgreSQL, no .env.
const T = "2026-01-01T00:00:00Z"
type Money = { v: string; ack?: "none" | "other" | "cleared" | "no_key" }
type Pay = { captured?: Money[]; refunded?: Money[]; canceled?: boolean; rowless?: boolean }
type Fixture = { id: string; total: number; payments: Pay[]; refunded: boolean; noSummary?: boolean }

const fixtures: Fixture[] = [
  { id: "full", total: 20, refunded: true, payments: [{ captured: [{ v: "20" }], refunded: [{ v: "20" }] }] },
  { id: "full_two_refunds", total: 20, refunded: true, payments: [{ captured: [{ v: "20" }], refunded: [{ v: "5" }, { v: "15" }] }] },
  { id: "partial", total: 20, refunded: false, payments: [{ captured: [{ v: "20" }], refunded: [{ v: "5" }] }] },
  { id: "none", total: 20, refunded: false, payments: [{ captured: [{ v: "20" }] }] },
  { id: "free", total: 0, refunded: false, payments: [] },
  { id: "subcent_left", total: 23.386, refunded: false, payments: [{ captured: [{ v: "23.386" }], refunded: [{ v: "23.38" }] }] },
  { id: "subcent_settled", total: 23.386, refunded: true, payments: [{ captured: [{ v: "23.386" }], refunded: [{ v: "23.38" }, { v: "0.006" }] }] },
  { id: "two_payments_one_left", total: 30, refunded: false, payments: [{ captured: [{ v: "10" }], refunded: [{ v: "10" }] }, { captured: [{ v: "20" }] }] },
  { id: "two_payments_both", total: 30, refunded: true, payments: [{ captured: [{ v: "10" }], refunded: [{ v: "10" }] }, { captured: [{ v: "20" }], refunded: [{ v: "20" }] }] },
  { id: "canceled_payment_ignored", total: 20, refunded: true, payments: [{ captured: [{ v: "20" }], refunded: [{ v: "20" }] }, { canceled: true, captured: [{ v: "99" }] }] },
  { id: "refund_more_than_capture", total: 20, refunded: true, payments: [{ captured: [{ v: "20" }], refunded: [{ v: "25" }] }] },
  // The refund row exists before the provider answers: without its acknowledgement the money may never have gone back.
  { id: "unconfirmed", total: 20, refunded: false, payments: [{ captured: [{ v: "20" }], refunded: [{ v: "20", ack: "none" }] }] },
  { id: "acknowledged_other", total: 20, refunded: false, payments: [{ captured: [{ v: "20" }], refunded: [{ v: "20", ack: "other" }] }] },
  { id: "cleared", total: 20, refunded: false, payments: [{ captured: [{ v: "20" }], refunded: [{ v: "20", ack: "cleared" }] }] },
  { id: "not_from_the_form", total: 20, refunded: false, payments: [{ captured: [{ v: "20" }], refunded: [{ v: "20", ack: "no_key" }] }] },
  { id: "one_confirmed_one_not", total: 20, refunded: false, payments: [{ captured: [{ v: "20" }], refunded: [{ v: "5" }, { v: "15", ack: "none" }] }] },
  { id: "second_payment_dated_without_rows", total: 40, refunded: false, payments: [{ captured: [{ v: "20" }], refunded: [{ v: "20" }] }, { rowless: true }] },
  { id: "no_total", total: 20, refunded: false, noSummary: true, payments: [{ captured: [{ v: "20" }], refunded: [{ v: "20" }] }] },
]

const refundId = (id: string, n: number) => `${id}_r${n}`
const refundMeta = (r: Money, n: number) => (r.ack === "no_key" ? null : { staff_refund_operation: { key: `k${n}` } })
const paymentMeta = (id: string, p: Pay) => ({
  staff_refund_operations: Object.fromEntries((p.refunded ?? []).flatMap((r, n): Array<[string, unknown]> =>
    r.ack === "none" ? [[`k${n}`, { request: "x" }]]
      : r.ack === "no_key" ? []
      : [[`k${n}`, { refund_id: r.ack === "other" ? "someone_else" : refundId(id, n), ...(r.ack === "cleared" ? { cleared: true } : {}) }]])),
})

const toGuard = (f: Fixture): GuardedPayment[] =>
  f.payments.map((p, k) => ({
    provider_id: "pp_system_default", amount: 10, raw_amount: null,
    captured_at: p.captured || p.rowless ? T : null, metadata: paymentMeta(`${f.id}_${k}`, p), canceled_at: p.canceled ? T : null,
    captures: (p.captured ?? []).map((c) => ({ amount: 0, raw_amount: { value: c.v } })),
    refunds: (p.refunded ?? []).map((c, n) => ({ id: refundId(`${f.id}_${k}`, n), metadata: refundMeta(c, n), amount: 0, raw_amount: { value: c.v } })),
  }))

describe("isFullyRefunded (pure rule)", () => {
  it.each(fixtures)("$id", (f) => {
    expect(isFullyRefunded({ total: f.noSummary ? null : f.total, payment_collections: [{ payments: toGuard(f) }] })).toBe(f.refunded)
  })

  it("never blocks on unknown data: unknown total, payments without money rows, or a free order", () => {
    const pay = [{ provider_id: "p", amount: 20, captured_at: T }] as GuardedPayment[]
    expect(isFullyRefunded({ total: null, payment_collections: [{ payments: pay }] })).toBe(false)
    expect(isFullyRefunded({ total: 20, payment_collections: [{ payments: pay }] })).toBe(false)
    expect(isFullyRefunded({ total: 0, payment_collections: [{ payments: [] }] })).toBe(false)
  })

  it("uses exact decimals from raw amounts, not floats", () => {
    const pay = [{ provider_id: "p", captured_at: T, captures: [{ raw_amount: { value: "28.97000000000000000001" } }], metadata: { staff_refund_operations: { k: { refund_id: "r" } } }, refunds: [{ id: "r", metadata: { staff_refund_operation: { key: "k" } }, raw_amount: { value: "28.97" } }] }] as GuardedPayment[]
    expect(isFullyRefunded({ total: 28.97, payment_collections: [{ payments: pay }] })).toBe(false)
  })
})

describe("what a refund in full changes for the fulfillment rule", () => {
  const order = { total: 20, custom_display_id: null, metadata: {}, payment_collections: [{ payments: toGuard(fixtures[0]) }] }
  it("refuses a NEW package with a plain sentence", () => {
    expect(fulfillmentBlock(order, { newPackage: true })).toBe(REFUNDED_FULFILLMENT_MESSAGE)
    expect(isOrderReady(order)).toBe(false)
  })
  it("still lets an existing package ship and be marked delivered", () => {
    expect(fulfillmentBlock(order)).toBeNull()
  })
  it("a partial refund changes nothing, and a free order stays free", () => {
    const partial = { ...order, payment_collections: [{ payments: toGuard(fixtures[2]) }] }
    expect(fulfillmentBlock(partial, { newPackage: true })).toBeNull()
    expect(fulfillmentBlock({ total: 0, payment_collections: [] }, { newPackage: true })).toBeNull()
  })
})

describe("SQL readers agree with the function", () => {
  let pg: PGlite
  const db = {
    raw: async (sql: string, bindings: readonly unknown[] = []) => {
      let i = 0
      return pg.query(sql.replace(/\?/g, () => `$${++i}`), [...bindings])
    },
    transaction: async () => { throw new Error("unused") },
  }
  beforeAll(async () => { pg = await newPGlite() }, PGLITE_TIMEOUT_MS)
  beforeAll(async () => {
    await pg.exec(`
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
    `)
    for (const [n, f] of fixtures.entries()) {
      await pg.query(`insert into "order" values ($1, $2, null, $3, 'pending', 1, null, false, '{}')`, [f.id, n + 1, T])
      await pg.query("insert into order_item values ($1, 1, null, 2, 0)", [f.id])
      if (!f.noSummary) await pg.query("insert into order_summary values ($1, 1, null, $2)", [f.id, { original_order_total: f.total, current_order_total: f.total }])
      await pg.query("insert into payment_collection values ($1, null)", [f.id])
      await pg.query("insert into order_payment_collection values ($1, $1, null)", [f.id])
      for (const [k, p] of f.payments.entries()) {
        const id = `${f.id}_${k}`
        await pg.query("insert into payment values ($1, 'pp_system_default', 10, null, $2, $3, null, $4, $5, $6)", [f.id, p.captured || p.rowless ? T : null, p.canceled ? T : null, T, id, paymentMeta(id, p)])
        for (const c of p.captured ?? []) await pg.query("insert into capture values ($1, 0, $2, null)", [id, { value: c.v }])
        for (const [n, r] of (p.refunded ?? []).entries()) await pg.query("insert into refund values ($1, 0, $2, null, $3, $4)", [id, { value: r.v }, refundId(id, n), refundMeta(r, n)])
      }
    }
  }, 30000)
  afterAll(async () => { await pg?.close() })

  it("the pack list leaves out exactly the orders the function calls refunded in full, with and without paid_only", async () => {
    for (const paidOnly of [false, true]) {
      const page = await loadPackableOrders(db, { limit: 100, offset: 0, paidOnly })
      const ids = page.orders.map((o) => o.id)
      for (const f of fixtures) {
        if (f.refunded) expect(ids).not.toContain(f.id)
      }
      // A partial refund, no refund and a free order are untouched.
      for (const id of ["partial", "none", "free", "subcent_left", "unconfirmed", "acknowledged_other", "cleared", "not_from_the_form", "one_confirmed_one_not", "second_payment_dated_without_rows"]) expect(ids).toContain(id)
      if (!paidOnly) expect(ids).toContain("no_total")
      expect(page.count).toBe(page.orders.length)
    }
  })

  it("the printed list drops a refunded order with its reason and keeps the others", async () => {
    const statuses = await loadPackOrderStatuses(db, fixtures.map((f) => f.id))
    for (const f of fixtures) {
      expect(statuses.get(f.id)?.refunded).toBe(f.refunded)
      expect(droppedReason(statuses.get(f.id))).toBe(f.refunded ? "refunded in full" : null)
    }
  })

  it("the stage report counts and lists no refunded order", async () => {
    const { orders } = await loadOrderStages(db)
    const ids = orders.map((o) => o.id)
    for (const f of fixtures) expect(ids.includes(f.id)).toBe(!f.refunded)
  })
})

describe("the admin routes", () => {
  const payments = toGuard(fixtures[0]).map((p) => ({ ...p, id: "pay_1" }))
  const container = {
    resolve: (key: string) => key === "query"
      ? { graph: async () => ({ data: [{ id: "order_1", status: "pending", custom_display_id: null, metadata: {}, payment_collections: [{ payments }] }] }) }
      : { raw: async () => ({ rows: [{ total: 20 }] }) },
  }
  const run = (params: Record<string, string>) => new Promise<unknown>((resolve) =>
    requirePaidBeforeFulfillment({ scope: container, params } as never, {} as never, (error?: unknown) => resolve(error)))

  it("refuses to create a new fulfillment for an order refunded in full", async () => {
    const error = (await run({ id: "order_1" })) as Error
    expect(error?.message).toBe(REFUNDED_FULFILLMENT_MESSAGE)
  })
  it("still lets an existing fulfillment be shipped or marked delivered (same guard, :fulfillment_id present)", async () => {
    expect(await run({ id: "order_1", fulfillment_id: "ful_1" })).toBeUndefined()
  })
})
