import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../__tests__/pglite"
import { loadPackableOrders } from "../../packing/load"
import { NOT_IMPORTED_SQL } from "../imported-sql"
import { isImportedFacts } from "../order-views"
import { loadStageInputs } from "../order-stages"

// Synthetic rows in an in-process PostgreSQL, no database variables. The point: a NULL in the imported predicate
// (a missing metadata key) must mean "not imported", never "hide the order".
type Row = { id: string; custom: string | null; meta: Record<string, unknown> }
const rows: Row[] = [
  { id: "native_plain", custom: null, meta: {} },
  { id: "native_custom_no_meta", custom: "A-100", meta: {} },
  { id: "native_custom_number_only", custom: "A-101", meta: { legacy_order_number: "A-101" } },
  { id: "native_custom_id_only", custom: "A-102", meta: { legacy_order_id: "x1" } },
  { id: "native_custom_mismatch", custom: "A-103", meta: { legacy_order_number: "Z", legacy_order_id: "x1" } },
  { id: "native_custom_empty_id", custom: "A-104", meta: { legacy_order_number: "A-104", legacy_order_id: "  " } },
  { id: "native_custom_numeric_id", custom: "A-105", meta: { legacy_order_number: "A-105", legacy_order_id: 7 } },
  { id: "imported", custom: "A-106", meta: { legacy_order_number: "A-106", legacy_order_id: "x9" } },
]

describe("NOT_IMPORTED_SQL", () => {
  let pg: PGlite
  const db = {
    raw: async (sql: string, bindings: readonly unknown[] = []) => {
      let index = 0
      return pg.query(sql.replace(/\?/g, () => `$${++index}`), [...bindings])
    },
    transaction: async () => { throw new Error("unused") },
  }
  const ts = "2026-01-01T00:00:00Z"

  // Only the boot gets the PGlite limit; the setup after it keeps its own.
  beforeAll(async () => {
    pg = await newPGlite()
  }, PGLITE_TIMEOUT_MS)
  beforeAll(async () => {
    await pg.exec(`
      create table "order" (id text primary key, display_id integer, custom_display_id text, created_at timestamptz, status text,
        version integer, deleted_at timestamptz, is_draft_order boolean, metadata jsonb);
      create table order_item (order_id text, version integer, deleted_at timestamptz, quantity numeric, fulfilled_quantity numeric);
      create table order_summary (order_id text, version integer, deleted_at timestamptz, totals jsonb);
      create table payment_collection (id text primary key, deleted_at timestamptz);
      create table order_payment_collection (order_id text, payment_collection_id text, deleted_at timestamptz);
      create table payment (payment_collection_id text, provider_id text, amount numeric, raw_amount jsonb,
        captured_at timestamptz, canceled_at timestamptz, deleted_at timestamptz, created_at timestamptz, id text, metadata jsonb);
      create table capture (payment_id text, amount numeric, raw_amount jsonb, deleted_at timestamptz);
      create table refund (payment_id text, amount numeric, raw_amount jsonb, deleted_at timestamptz, id text, metadata jsonb);
      create table order_fulfillment (order_id text, fulfillment_id text, deleted_at timestamptz);
      create table fulfillment (id text primary key, created_at timestamptz, shipped_at timestamptz, canceled_at timestamptz, deleted_at timestamptz);
    `)
    for (const [i, r] of rows.entries()) {
      await pg.query(`insert into "order" values ($1, $2, $3, $4, 'pending', 1, null, false, $5)`, [r.id, i + 1, r.custom, ts, JSON.stringify(r.meta)])
      await pg.query("insert into order_item values ($1, 1, null, 2, 0)", [r.id])
      await pg.query("insert into order_summary values ($1, 1, null, $2)", [r.id, { original_order_total: 20, current_order_total: 20 }])
    }
  }, 30000)
  afterAll(async () => { await pg?.close() })

  it("agrees with isImportedFacts on every row shape, including NULL comparisons", async () => {
    const res = await pg.query<{ id: string }>(`select o.id from "order" o where ${NOT_IMPORTED_SQL} order by o.id`)
    const kept = res.rows.map((r) => r.id).sort()
    const expected = rows
      .filter((r) => !isImportedFacts(r.custom, r.meta.legacy_order_id, r.meta.legacy_order_number))
      .map((r) => r.id)
      .sort()
    expect(kept).toEqual(expected)
    expect(kept).toContain("native_custom_no_meta")
    expect(kept).not.toContain("imported")
  })

  it("the stage report keeps a native order that has a custom id but no legacy metadata", async () => {
    const { orders } = await loadStageInputs(db as never)
    const ids = orders.map((o) => o.id)
    expect(ids).toContain("native_custom_no_meta")
    expect(ids).toContain("native_custom_number_only")
    expect(ids).not.toContain("imported")
  })

  it("the packing list keeps the same orders", async () => {
    const { orders } = await loadPackableOrders(db as never, { limit: 100, offset: 0 })
    const ids = orders.map((o) => o.id)
    expect(ids).toContain("native_custom_no_meta")
    expect(ids).not.toContain("imported")
  })
})
