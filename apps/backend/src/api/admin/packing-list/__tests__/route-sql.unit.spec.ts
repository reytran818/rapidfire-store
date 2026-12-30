import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../../../lib/__tests__/pglite"
import { GET } from "../route"

jest.mock("../../../../lib/delivery/orders", () => ({ orderDeliveryView: async () => null }))
jest.mock("../../../../lib/recommendations/sources", () => ({ loadBrandNames: async () => ({}) }))

// Only the boot gets the PGlite limit; the test keeps its own.
let pg: PGlite
beforeAll(async () => { pg = await newPGlite() }, PGLITE_TIMEOUT_MS)
afterAll(async () => { await pg?.close() })

it("prints completed paid orders honestly and excludes canceled/imported orders through the screen route", async () => {
  await pg.exec(`
    create table "order" (id text primary key, display_id integer, custom_display_id text, created_at timestamptz,
      status text, version integer, deleted_at timestamptz, is_draft_order boolean, metadata jsonb);
    create table order_item (order_id text, version integer, deleted_at timestamptz, quantity numeric, fulfilled_quantity numeric, item_id text);
    create table order_summary (order_id text, version integer, deleted_at timestamptz, totals jsonb);
    create table payment_collection (id text primary key, deleted_at timestamptz);
    create table order_payment_collection (order_id text, payment_collection_id text, deleted_at timestamptz);
    create table payment (id text, payment_collection_id text, provider_id text, amount numeric, raw_amount jsonb,
      captured_at timestamptz, canceled_at timestamptz, deleted_at timestamptz, created_at timestamptz, metadata jsonb);
      create table capture (payment_id text, amount numeric, raw_amount jsonb, deleted_at timestamptz);
      create table refund (payment_id text, amount numeric, raw_amount jsonb, deleted_at timestamptz, id text, metadata jsonb);
    create table fulfillment (id text primary key, shipped_at timestamptz, canceled_at timestamptz, deleted_at timestamptz);
    create table order_fulfillment (order_id text, fulfillment_id text, deleted_at timestamptz);
    create table order_line_item (id text, product_id text, variant_id text, product_title text, variant_title text);
    create table product_variant (id text, sku text);
    create table product_category_product (product_id text, product_category_id text);
    create table product_category (id text, name text);
    create table product_product_strain_strain_profile (product_id text, strain_profile_id text, deleted_at timestamptz);
    create table strain_profile (id text, brands text[], deleted_at timestamptz);
  `)
  for (const [i, id, status, captured] of [
    [1, "completed_paid", "completed", true], [2, "unpaid", "pending", false],
    [3, "canceled", "canceled", true], [4, "imported", "pending", true],
  ] as const) {
    await pg.query(`insert into "order" values ($1,$2,$3,'2026-01-01',$4,1,null,false,$5)`, [id, i, id === "imported" ? "OLD" : null, status,
      id === "imported" ? { legacy_order_number: "OLD", legacy_order_id: "legacy" } : {}])
    await pg.query("insert into order_item values ($1,1,null,1,0,$1)", [id])
    await pg.query("insert into order_line_item values ($1,null,null,'Item',null)", [id])
    await pg.query("insert into order_summary values ($1,1,null,$2)", [id, { original_order_total: 20 }])
    await pg.query("insert into payment_collection values ($1,null)", [id])
    await pg.query("insert into order_payment_collection values ($1,$1,null)", [id])
    await pg.query("insert into payment values ($1,$1,'pp_crypto_default',20,null,$2,null,null,'2026-01-01')", [id, captured ? "2026-01-01" : null])
  }
  const db = { raw: async (sql: string, bindings: readonly unknown[] = []) => {
    let index = 0
    return pg.query(sql.replace(/\?/g, () => `$${++index}`), [...bindings])
  } }
  const res = { json: jest.fn() }
  await GET({ query: { order_ids: "completed_paid,unpaid,canceled,imported" }, scope: { resolve: () => db } } as never, res as never)
  const result = res.json.mock.calls[0][0]
  expect(result.orders).toEqual(expect.arrayContaining([
    expect.objectContaining({ order_id: "completed_paid", paid: true, order_status: "completed", stage: "paid_unpacked" }),
    expect.objectContaining({ order_id: "unpaid", paid: false, stage: "awaiting_payment" }),
  ]))
  expect(result.orders).toHaveLength(2)
  expect(result.unpaid_count).toBe(1)
  expect(result.skipped_order_ids).toEqual(["canceled", "imported"])
  expect(result.total_units).toBe(1)
}, 30000)
