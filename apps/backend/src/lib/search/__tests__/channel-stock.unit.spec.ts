import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../__tests__/pglite"
import { schemaCoverage, REVIEWED_SCHEMA } from "../../data-requests/schema-coverage"
import { buildSnapshot, resetCatalogForTesting, setSnapshotForTesting } from "../catalog"
import type { Db } from "../db"
import { loadRawProducts, refreshSearchIndex, resetSchemaStateForTesting } from "../index-build"
import { buildQueryTokens, fuzzyTitles, runSearch } from "../query"
import { suggest } from "../suggest"
import { emptyFilters, type Sort } from "../types"

jest.setTimeout(120_000)

// Execute the production source SQL, upsert and search SQL against synthetic relations.
// No connection to customer data or a configured PostgreSQL database.
describe("search availability by channel", () => {
  let pg: PGlite
  let db: Db
  // Only the boot gets the PGlite limit; the setup after it keeps its own.
  beforeAll(async () => {
    const { pg_trgm } = await import("@electric-sql/pglite/contrib/pg_trgm")
    pg = await newPGlite({ extensions: { pg_trgm } })
  }, PGLITE_TIMEOUT_MS)
  beforeAll(async () => {
    const wrap = (session: Pick<PGlite, "query">): Db => ({
      raw: async (sql, bindings = []) => {
        if (sql.includes("pg_advisory_xact_lock")) return { rows: [] }
        let n = 0
        return session.query(sql.replace(/\?/g, () => `$${++n}`), [...bindings])
      },
    })
    // Every size is priced (one USD amount per price set): an unpriced size is never in stock (audit 8, finding 1).
    const calculatePrices = async ({ id }: { id: string[] }) => id.map((priceSetId) => ({ id: priceSetId, calculated_amount: 10 }))
    db = {
      ...wrap(pg),
      calculatePrices: calculatePrices as unknown as Db["calculatePrices"],
      transaction: (work) => pg.transaction((tx) => work({ ...wrap(tx), calculatePrices: calculatePrices as unknown as Db["calculatePrices"] })),
    }
    const tables: Record<string, string> = {
      product: "id text, handle text, title text, subtitle text, description text, thumbnail text, created_at timestamptz, metadata jsonb, status text, deleted_at timestamptz",
      product_variant: "id text, product_id text, title text, manage_inventory boolean, allow_backorder boolean, deleted_at timestamptz",
      product_variant_inventory_item: "variant_id text, inventory_item_id text, required_quantity numeric, deleted_at timestamptz",
      inventory_level: "location_id text, inventory_item_id text, stocked_quantity numeric, reserved_quantity numeric, deleted_at timestamptz",
      product_variant_price_set: "variant_id text, price_set_id text, deleted_at timestamptz",
      price: "price_set_id text, amount numeric, currency_code text, rules_count integer, min_quantity numeric, price_list_id text, deleted_at timestamptz",
      price_list: "id text, status text, type text, rules_count integer, starts_at timestamptz, ends_at timestamptz, deleted_at timestamptz",
      region: "id text, currency_code text, deleted_at timestamptz",
      region_country: "iso_2 text, region_id text, deleted_at timestamptz",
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
      sales_channel_stock_location: "sales_channel_id text, stock_location_id text, deleted_at timestamptz",
      stock_location: "id text, deleted_at timestamptz",
      inventory_item: "id text, deleted_at timestamptz",
      sales_channel: "id text, deleted_at timestamptz",
    }
    for (const [table, columns] of Object.entries(tables)) await pg.exec(`create table "${table}" (${columns})`)
    await pg.exec(`
      insert into sales_channel values ('sc_web', null), ('sc_other', null);
      insert into stock_location values ('local', null), ('foreign', null), ('deleted', now());
      insert into sales_channel_stock_location values
        ('sc_web', 'local', null), ('sc_other', 'foreign', null),
        ('sc_web', 'foreign', now()), ('sc_web', 'deleted', null);
      insert into inventory_item values ('pool', null), ('second', null), ('gone', now());
      insert into inventory_level values
        ('local', 'pool', 2, 2, null), ('foreign', 'pool', 20, 0, null),
        ('deleted', 'pool', 100, 0, null), ('local', 'pool', 100, 0, now()),
        ('local', 'second', 3, 0, null), ('local', 'gone', 100, 0, null);
    `)
    const products = [
      ["foreign", true, false], ["kit", true, false], ["missing", true, false],
      ["unmanaged", false, false], ["backorder", true, true], ["unknown", null, false],
      ["deleted_item", true, false],
    ] as const
    for (const [id, managed, backorder] of products) {
      await pg.query("insert into product (id, handle, title, status) values ($1, $1, $1, 'published')", [id])
      await pg.query("insert into product_variant (id, product_id, title, manage_inventory, allow_backorder) values ($1, $1, '1g', $2, $3)", [id, managed, backorder])
      await pg.query("insert into product_variant_price_set (variant_id, price_set_id) values ($1, $1)", [id])
      await pg.query("insert into product_sales_channel values ($1, 'sc_web', null), ($1, 'sc_other', null)", [id])
    }
    await pg.exec(`
      insert into product_variant_inventory_item values
        ('foreign', 'pool', 1, null), ('kit', 'pool', 2, null), ('kit', 'second', 4, null),
        ('deleted_item', 'gone', 1, null);
    `)
    resetSchemaStateForTesting()
    await refreshSearchIndex(db)
  })
  afterAll(async () => {
    setSnapshotForTesting(null)
    resetCatalogForTesting()
    resetSchemaStateForTesting()
    await pg?.close()
  })

  it("reviews every search document column from the current runtime schema", async () => {
    // Reuse the catalog fixture so column coverage needs no additional database startup.
    const { rows } = await pg.query<{ table_name: string; column_name: string }>(
      "select table_name, column_name from information_schema.columns where table_schema = 'public' and table_name = 'smart_search_doc'"
    )
    expect(schemaCoverage(rows)).toEqual([])
    expect(REVIEWED_SCHEMA["public.smart_search_doc"].inventoryKey).toBe("custom.smart_search_doc")
  })

  it("does not advertise foreign or unreadable inventory, and requires every kit component", async () => {
    const rows = await loadRawProducts(db)
    const foreign = rows.find((row) => row.id === "foreign")
    expect(foreign).toMatchObject({ in_stock_sales_channel_ids: ["sc_other"] })
    for (const id of ["kit", "missing", "unknown", "deleted_item"]) {
      expect(rows.find((row) => row.id === id)).toMatchObject({ in_stock_sales_channel_ids: [] })
    }
    for (const id of ["unmanaged", "backorder"]) {
      expect(rows.find((row) => row.id === id)).toMatchObject({ in_stock_sales_channel_ids: ["sc_other", "sc_web"] })
    }
  })

  it("requires each kit component to fit at one channel location", async () => {
    await pg.exec(`
      insert into stock_location values ('split_a', null), ('split_b', null);
      insert into sales_channel_stock_location values ('sc_web', 'split_a', null), ('sc_web', 'split_b', null);
      insert into inventory_item values ('split_pool', null), ('kit_part', null);
      insert into product (id, handle, title, status) values ('split', 'split', 'Split', 'published');
      insert into product_variant values ('split', 'split', '3.5g', true, false, null);
      insert into product_variant_price_set (variant_id, price_set_id) values ('split', 'split');
      insert into product_sales_channel values ('split', 'sc_web', null);
      insert into product_variant_inventory_item values ('split', 'split_pool', 7, null), ('split', 'kit_part', 2, null);
      insert into inventory_level values ('split_a', 'split_pool', 4, 0, null), ('split_b', 'split_pool', 3, 0, null),
        ('split_b', 'kit_part', 2, 0, null);
    `)
    try {
      const stock = async () => (await loadRawProducts(db)).find((row) => row.id === "split")
      expect(await stock()).toMatchObject({ in_stock: false, in_stock_sales_channel_ids: [] })
      await pg.exec("update inventory_level set stocked_quantity = 7 where inventory_item_id = 'split_pool' and location_id = 'split_a'")
      // Different kit components may reserve from different locations.
      expect(await stock()).toMatchObject({ in_stock: true, in_stock_sales_channel_ids: ["sc_web"] })
      await pg.exec("update inventory_level set reserved_quantity = 1 where inventory_item_id = 'split_pool' and location_id = 'split_a'")
      expect(await stock()).toMatchObject({ in_stock: false })
    } finally {
      await pg.exec("delete from product where id = 'split'")
    }
  })

  it.each<Sort>(["relevance", "popular", "price_asc", "price_desc", "newest", "potency"])("uses channel stock for returned availability and %s ordering", async (sort) => {
    const rows = await runSearch(db, { tokens: [], filters: {}, sort, limit: 24, salesChannelIds: ["sc_web"] })
    expect(rows.find((row) => row.product_id === "foreign")?.in_stock).toBe(false)
    expect(rows.slice(0, 2).map((row) => row.product_id).sort()).toEqual(["backorder", "unmanaged"])
    const other = await runSearch(db, { tokens: [], filters: {}, sort, limit: 24, salesChannelIds: ["sc_other"] })
    expect(other.find((row) => row.product_id === "foreign")?.in_stock).toBe(true)
  })

  it("applies channel stock before filtering and limiting token matches", async () => {
    const input = { tokens: buildQueryTokens("foreign"), filters: { in_stock: true }, sort: "relevance" as const, limit: 1 }
    expect(await runSearch(db, { ...input, salesChannelIds: ["sc_web"] })).toEqual([])
    expect(await runSearch(db, { ...input, salesChannelIds: ["sc_other"] })).toEqual([expect.objectContaining({ product_id: "foreign", in_stock: true })])
    expect(await runSearch(db, { ...input, salesChannelIds: ["sc_web", "sc_other"] })).toHaveLength(1)
  })

  it("denies empty channel scopes in search and fuzzy lookup", async () => {
    expect(await runSearch(db, { tokens: [], filters: emptyFilters(), sort: "relevance", limit: 24, salesChannelIds: [] })).toEqual([])
    expect(await fuzzyTitles(db, "foreign", 6, [])).toEqual([])
  })

  it("uses channel stock in fuzzy fallback availability", async () => {
    expect(await fuzzyTitles(db, "foreign", 6, ["sc_web"])).toEqual([expect.objectContaining({ product_id: "foreign", in_stock: false })])
    expect(await fuzzyTitles(db, "foreign", 6, ["sc_other"])).toEqual([expect.objectContaining({ product_id: "foreign", in_stock: true })])
  })

  it("ranks prefix suggestions by stock in the requested channel", async () => {
    const snapshot = buildSnapshot([
      { product_id: "foreign", handle: "foreign", title: "Match A", title_norm: "match a", in_stock: true, sales_channel_ids: ["sc_web", "sc_other"], in_stock_sales_channel_ids: ["sc_other"] },
      { product_id: "local", handle: "local", title: "Match B", title_norm: "match b", in_stock: true, sales_channel_ids: ["sc_web", "sc_other"], in_stock_sales_channel_ids: ["sc_web"] },
      { product_id: "local2", handle: "local2", title: "Match C", title_norm: "match c", in_stock: true, sales_channel_ids: ["sc_web", "sc_other"], in_stock_sales_channel_ids: ["sc_web"] },
    ])
    setSnapshotForTesting(snapshot)
    expect((await suggest({ db }, "match", ["sc_web"])).products.map((row) => row.id)).toEqual(["local", "local2", "foreign"])
  })
})
