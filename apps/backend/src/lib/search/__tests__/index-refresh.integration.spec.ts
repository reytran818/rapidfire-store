import { randomUUID } from "crypto"
import knex, { type Knex } from "knex"
import type { Db } from "../db"
import type * as Catalog from "../catalog"
import { CREATE_TABLE_SQL, CREATE_BUDGET_TABLE_SQL } from "../schema-sql"
import { loadRawProducts } from "../index-build"

jest.setTimeout(30_000)

function independentCatalog(): typeof Catalog {
  let catalog!: typeof Catalog
  jest.isolateModules(() => { catalog = require("../catalog") })
  return catalog
}

// Real PostgreSQL transactions, locks, upserts and deletes. Only the catalog source is
// substituted with an isolated fixture table. Never reads customer or order records.
describe("shared search writer on PostgreSQL", () => {
  const schema = `search_refresh_${randomUUID().replace(/-/g, "")}`
  let dbA: Knex
  let dbB: Knex

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? "")
    if (url.hostname !== "127.0.0.1" || url.port !== "5432" || !/^\/(?:rl_fix_catalog_search_r4|rf_itest_[a-z0-9_]+)$/.test(url.pathname)) {
      throw new Error("This suite requires the lane's isolated test database")
    }
    const config = { client: "pg", connection: url.toString(), searchPath: [schema], pool: { min: 0, max: 2 } }
    dbA = knex(config)
    dbB = knex(config)
    await dbA.raw("create schema ??", [schema])
    await dbA.raw(CREATE_TABLE_SQL)
    await dbA.raw(CREATE_BUDGET_TABLE_SQL)
    await dbA.raw("create table search_refresh_source (id text, handle text, title text, price_from numeric, in_stock boolean)")
  })

  beforeEach(async () => {
    await dbA("smart_search_doc").delete()
    await dbA("search_refresh_source").delete()
    await dbA("search_refresh_source").insert({ id: "fixture_product", handle: "fixture", title: "Fixture", price_from: 40, in_stock: true })
  })

  afterAll(async () => {
    try { await dbA?.raw("drop schema if exists ?? cascade", [schema]) }
    finally { await Promise.all([dbA?.destroy(), dbB?.destroy()]) }
  })

  function connection(db: Knex, afterRead: () => Promise<void> = async () => {}, failDelete = false, onLockAttempt: () => void = () => {}): Db {
    const wrap = (session: Knex): Db => ({
      raw: async (sql, bindings = []) => {
        if (sql.includes("pg_advisory_xact_lock")) onLockAttempt()
        if (sql.includes("to_regclass")) return session.raw("select to_regclass(?) as t, to_regclass(?) as b", [`${schema}.smart_search_doc`, `${schema}.smart_search_budget`])
        if (sql.includes("from product p")) {
          const result = await session.raw("select * from search_refresh_source")
          await afterRead()
          return result
        }
        if (failDelete && sql.includes("delete from")) throw new Error("fixture write failure")
        return session.raw(sql, bindings as Knex.RawBinding[])
      },
    })
    return { ...wrap(db), transaction: (work) => db.transaction((tx) => work(wrap(tx))) }
  }

  it.each(["unpublish", "price and stock"])("serializes independent process states through the final %s write", async (change) => {
    let read!: () => void
    const readReady = new Promise<void>((resolve) => { read = resolve })
    let release!: () => void
    const paused = new Promise<void>((resolve) => { release = resolve })
    const a = independentCatalog()
    const b = independentCatalog()
    const first = a.refreshCatalogNow(connection(dbA, async () => { read(); await paused }))
    let second: Promise<void> | undefined
    try {
      await readReady
      if (change === "unpublish") await dbB("search_refresh_source").delete()
      else await dbB("search_refresh_source").update({ price_from: 20, in_stock: false })
      let secondRead = false
      let reached!: () => void
      const reachedBoundary = new Promise<void>((resolve) => { reached = resolve })
      second = b.refreshCatalogNow(connection(dbB, async () => { secondRead = true; reached() }, false, reached))
      // Wait for the second writer's lock attempt (or its unsafe catalog read).
      await reachedBoundary
      expect(secondRead).toBe(false)
    } finally {
      release()
      await Promise.all([first, second])
    }
    const rows = await dbA("smart_search_doc").select("product_id", "price_from", "in_stock")
    if (change === "unpublish") expect(rows).toEqual([])
    else expect(rows).toEqual([{ product_id: "fixture_product", price_from: "20", in_stock: false }])
  })

  it("rolls back partial writes and releases the shared lock after failure", async () => {
    const a = independentCatalog()
    const b = independentCatalog()
    await expect(a.refreshCatalogNow(connection(dbA, undefined, true))).rejects.toThrow("fixture write failure")
    expect(await dbA("smart_search_doc").select("product_id")).toEqual([])
    await b.refreshCatalogNow(connection(dbB))
    expect(await dbA("smart_search_doc").select("product_id")).toEqual([{ product_id: "fixture_product" }])
  })

  it("excludes staff customer flags, order flags and imported testers from search popularity", async () => {
    const tx = await dbA.transaction()
    try {
      // Minimal relational fixtures for the real catalog SQL. All rows and tables roll back.
      const tables: Record<string, string> = {
        product: "id text, handle text, title text, subtitle text, description text, thumbnail text, created_at timestamptz, metadata jsonb, status text, deleted_at timestamptz",
        product_variant: "id text, product_id text, title text, manage_inventory boolean, allow_backorder boolean, deleted_at timestamptz",
        product_variant_inventory_item: "variant_id text, inventory_item_id text, required_quantity numeric, deleted_at timestamptz",
        inventory_item: "id text, deleted_at timestamptz",
        stock_location: "id text, deleted_at timestamptz",
        sales_channel: "id text, deleted_at timestamptz",
        sales_channel_stock_location: "sales_channel_id text, stock_location_id text, deleted_at timestamptz",
        inventory_level: "inventory_item_id text, location_id text, stocked_quantity numeric, reserved_quantity numeric, deleted_at timestamptz",
        product_variant_price_set: "variant_id text, price_set_id text, deleted_at timestamptz",
        price: "price_set_id text, amount numeric, currency_code text, rules_count integer, min_quantity numeric, price_list_id text, deleted_at timestamptz",
        price_list: "id text, status text, type text, rules_count integer, starts_at timestamptz, ends_at timestamptz, deleted_at timestamptz",
        order_item: "item_id text, order_id text, quantity numeric, version integer, deleted_at timestamptz",
        order_line_item: "id text, product_id text",
        order: "id text, custom_display_id text, customer_id text, status text, version integer, created_at timestamptz, metadata jsonb, deleted_at timestamptz",
        order_payment_collection: "order_id text, payment_collection_id text, deleted_at timestamptz",
        payment_collection: "id text, status text, deleted_at timestamptz",
        product_sales_channel: "product_id text, sales_channel_id text, deleted_at timestamptz",
        product_category_product: "product_id text, product_category_id text",
        product_category: "id text, handle text, name text, rank integer, is_active boolean, is_internal boolean, deleted_at timestamptz",
        product_product_strain_strain_profile: "product_id text, strain_profile_id text, deleted_at timestamptz",
        strain_profile: "id text, strain_type text, lineage text, tier text, subcategory text, brands text[], effects text[], effects_source text, terpenes text[], flavor_notes text[], thc_percentage numeric, lab_certified boolean, thc_mg_per_unit numeric, thc_mg_total numeric, coa_url text, lab_tested_at timestamptz, data_source text, potency_unit text, featured boolean, on_sale boolean, rating numeric, deleted_at timestamptz",
        staff_flag: "target_type text, target_id text, flag text, deleted_at timestamptz",
        loyalty_account: "customer_id text, metadata jsonb, deleted_at timestamptz",
      }
      for (const [table, columns] of Object.entries(tables)) await tx.raw(`create table ?? (${columns})`, [table])
      await tx("product").insert({ id: "fixture_product", handle: "fixture", title: "Fixture", status: "published" })
      await tx("order_line_item").insert({ id: "fixture_line", product_id: "fixture_product" })
      await tx("order").insert(["regular", "staff", "flagged_order", "imported"].map((id) => ({
        id, custom_display_id: id, customer_id: `fixture_${id}`, status: "pending", version: 1, created_at: new Date(), metadata: { legacy_order_id: id, legacy_order_number: id, legacy_payment: { status: "completed" } },
      })))
      await tx("order_item").insert([
        { order_id: "regular", quantity: 2 }, { order_id: "staff", quantity: 20 },
        { order_id: "flagged_order", quantity: 30 }, { order_id: "imported", quantity: 40 },
      ].map((row) => ({ ...row, item_id: "fixture_line", version: 1 })))
      await tx("staff_flag").insert([
        { target_type: "customer", target_id: "fixture_staff", flag: "tester" },
        { target_type: "order", target_id: "flagged_order", flag: "tester" },
        { target_type: "customer", target_id: "fixture_regular", flag: "tester", deleted_at: new Date() },
      ])
      await tx("loyalty_account").insert({ customer_id: "fixture_imported", metadata: { legacy_internal: { is_tester: true } } })
      const rows = await loadRawProducts(tx as unknown as Db)
      expect(rows).toHaveLength(1)
      expect(Number(rows[0].popularity)).toBe(2)
    } finally {
      await tx.rollback()
    }
  })
})
