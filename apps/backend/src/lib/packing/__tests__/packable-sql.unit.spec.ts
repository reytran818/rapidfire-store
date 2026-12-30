import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../__tests__/pglite"
import { isOrderPaid, type GuardedPayment } from "../../../modules/cashapp-payment/lib/fulfillment-guard"
import { loadPackableOrders } from "../load"

const timestamp = "2026-01-01T00:00:00Z"
const payment = (extra: Record<string, unknown> = {}) => ({
  provider_id: "pp_cashapp_default", amount: 20, raw_amount: null,
  captured_at: null, canceled_at: null, deleted_at: null, ...extra,
})
type Fixture = {
  id: string
  total: number | null
  paid: boolean
  payments: ReturnType<typeof payment>[]
  collectionDeleted?: boolean
  linkDeleted?: boolean
  rawJsonNull?: boolean
}

// Synthetic rows in an in-process PostgreSQL instance, discarded on close.
// No .env, server connection or database variables are used.
const fixtures: Fixture[] = [
  { id: "free", total: 0, paid: true, payments: [] },
  { id: "free_zero_uncaptured", total: 0, paid: true, payments: [payment({ amount: 0 })] },
  { id: "free_canceled", total: 0, paid: true, payments: [payment({ canceled_at: timestamp })] },
  { id: "canceled_only", total: 20, paid: false, payments: [payment({ captured_at: timestamp, canceled_at: timestamp })] },
  { id: "uncaptured", total: 20, paid: false, payments: [payment()] },
  { id: "captured", total: 20, paid: true, payments: [payment({ captured_at: timestamp })] },
  { id: "mixed", total: 20, paid: false, payments: [payment({ captured_at: timestamp }), payment()] },
  { id: "captured_and_canceled", total: 20, paid: true, payments: [payment({ captured_at: timestamp }), payment({ canceled_at: timestamp })] },
  { id: "deleted_collection_capture", total: 20, paid: false, collectionDeleted: true, payments: [payment({ captured_at: timestamp })] },
  { id: "deleted_collection_uncaptured", total: 0, paid: true, collectionDeleted: true, payments: [payment()] },
  { id: "deleted_payment_capture", total: 20, paid: false, payments: [payment({ captured_at: timestamp, deleted_at: timestamp })] },
  { id: "deleted_payment_uncaptured", total: 0, paid: true, payments: [payment({ deleted_at: timestamp })] },
  { id: "deleted_link_capture", total: 20, paid: false, linkDeleted: true, payments: [payment({ captured_at: timestamp })] },
  { id: "deleted_link_uncaptured", total: 0, paid: true, linkDeleted: true, payments: [payment()] },
  { id: "no_payment", total: 20, paid: false, payments: [] },
  { id: "unknown_total", total: null, paid: false, payments: [] },
  { id: "raw_zero_uncaptured", total: 0, paid: true, payments: [payment({ raw_amount: { value: "0", precision: 20 } })] },
  { id: "raw_zero_captured", total: 20, paid: false, payments: [payment({ raw_amount: { value: "0", precision: 20 }, captured_at: timestamp })] },
  { id: "raw_positive_uncaptured", total: 0, paid: false, payments: [payment({ amount: 0, raw_amount: { value: "20.25", precision: 20 } })] },
  { id: "raw_positive_captured", total: 20, paid: true, payments: [payment({ amount: 0, raw_amount: { value: "20.25", precision: 20 }, captured_at: timestamp })] },
  { id: "raw_json_null", total: 0, paid: false, rawJsonNull: true, payments: [payment()] },
  { id: "raw_null_value", total: 0, paid: true, payments: [payment({ raw_amount: { value: null } })] },
  { id: "raw_negative_uncaptured", total: 0, paid: true, payments: [payment({ raw_amount: { value: "-1", precision: 20 } })] },
]

describe("packing paid_only SQL execution", () => {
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
    await pg.exec(`
      create table "order" (id text primary key, display_id integer, custom_display_id text,
        created_at timestamptz, status text, version integer, deleted_at timestamptz,
        is_draft_order boolean, metadata jsonb);
      create table order_item (order_id text, version integer, deleted_at timestamptz,
        quantity numeric, fulfilled_quantity numeric);
      create table order_summary (order_id text, version integer, deleted_at timestamptz, totals jsonb);
      create table payment_collection (id text primary key, deleted_at timestamptz);
      create table order_payment_collection (order_id text, payment_collection_id text, deleted_at timestamptz);
      create table payment (payment_collection_id text, provider_id text, amount numeric, raw_amount jsonb,
        captured_at timestamptz, canceled_at timestamptz, deleted_at timestamptz, created_at timestamptz, id text, metadata jsonb);
      create table capture (payment_id text, amount numeric, raw_amount jsonb, deleted_at timestamptz);
      create table refund (payment_id text, amount numeric, raw_amount jsonb, deleted_at timestamptz, id text, metadata jsonb);
    `)
    for (const [index, f] of fixtures.entries()) {
      await pg.query(`insert into "order" values ($1, $2, null, $3, 'pending', 1, null, false, '{}')`, [f.id, index + 1, timestamp])
      await pg.query("insert into order_item values ($1, 1, null, 2, 0)", [f.id])
      await pg.query("insert into order_summary values ($1, 1, null, $2)", [f.id, { original_order_total: f.total, current_order_total: f.total }])
      await pg.query("insert into payment_collection values ($1, $2)", [f.id, f.collectionDeleted ? timestamp : null])
      await pg.query("insert into order_payment_collection values ($1, $1, $2)", [f.id, f.linkDeleted ? timestamp : null])
      for (const p of f.payments) {
        await pg.query("insert into payment values ($1, $2, $3, $4, $5, $6, $7, $8)", [f.id, p.provider_id, p.amount, p.raw_amount, p.captured_at, p.canceled_at, p.deleted_at, timestamp])
      }
      if (f.rawJsonNull) {
        await pg.query("update payment set raw_amount = 'null'::jsonb where payment_collection_id = $1", [f.id])
      }
    }
  }, 30000)

  afterAll(async () => { await pg?.close() })

  it.each(fixtures)("$id: the SQL filter, flag and guard agree with paid=$paid", async (f) => {
    const all = await loadPackableOrders(db, { limit: 100, offset: 0 })
    const filtered = await loadPackableOrders(db, { limit: 100, offset: 0, paidOnly: true })
    const guardPayments = f.collectionDeleted || f.linkDeleted ? [] : f.payments.filter((p) => !p.deleted_at)
    expect(isOrderPaid({ total: f.total, payment_collections: [{ payments: guardPayments as GuardedPayment[] }] })).toBe(f.paid)
    expect(all.orders.find((o) => o.id === f.id)?.paid).toBe(f.paid)
    expect(filtered.orders.some((o) => o.id === f.id)).toBe(f.paid)
  })

  it.each([
    ["positive amount", (sql: string) => sql.replace(/and (?:p2\.amount|\(case[^\n]+?end\)) > 0/g, "")],
    ["cancellation", (sql: string) => sql.replace(/and p2\.canceled_at is null/g, "")],
    ["live collection", (sql: string) => sql.replace(/and pc2\.deleted_at is null/g, "")],
    ["live payment", (sql: string) => sql.replace(/and p2\.deleted_at is null/g, "")],
    ["live order link", (sql: string) => sql.replace(/and opc2\.deleted_at is null/g, "")],
  ] as const)("fixtures detect removing the %s predicate", async (_name, mutate) => {
    const mutatedDb = { ...db, raw: (sql: string, bindings?: readonly unknown[]) => db.raw(mutate(sql), bindings) }
    const filtered = await loadPackableOrders(mutatedDb, { limit: 100, offset: 0, paidOnly: true })
    // Negative controls prove these fixtures exercise each filter condition at runtime.
    expect(filtered.orders.map((o) => o.id).sort()).not.toEqual(fixtures.filter((f) => f.paid).map((f) => f.id).sort())
  })

  it("counts and pages exactly the paid rows of a nonempty fixture set", async () => {
    const all = await loadPackableOrders(db, { limit: 100, offset: 0 })
    const expectedIds = fixtures.filter((f) => f.paid).map((f) => f.id).sort()
    expect(all.orders.filter((o) => o.paid).map((o) => o.id).sort()).toEqual(expectedIds)
    expect(all.count).toBe(fixtures.length)
    const ids: string[] = []
    for (let offset = 0; offset < expectedIds.length; offset += 3) {
      const page = await loadPackableOrders(db, { limit: 3, offset, paidOnly: true })
      expect(page.count).toBe(expectedIds.length)
      expect(page.orders.every((o) => o.paid)).toBe(true)
      ids.push(...page.orders.map((o) => o.id))
    }
    expect(ids.sort()).toEqual(expectedIds)
  })
})
