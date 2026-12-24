import { refreshSearchIndex, resetSchemaStateForTesting } from "../index-build"
import { runSearch } from "../query"
import { catalogSqlFixture } from "./catalog-sql-fixture"
import { resetCatalogForTesting } from "../catalog"
import { smartSearch } from "../smart-search"
import { loadLimits } from "../rate-limit"
import { MemoryStore } from "../store"

jest.setTimeout(60_000)

async function withCatalog(check: (fixture: Awaited<ReturnType<typeof catalogSqlFixture>>) => Promise<void>) {
  const fixture = await catalogSqlFixture()
  resetSchemaStateForTesting()
  try { await check(fixture) } finally { resetCatalogForTesting(); await fixture.close() }
}

it("ignores ten units at a location outside the requesting channel", async () => withCatalog(async ({ db, pg }) => {
  await pg.exec("update inventory_level set stocked_quantity = case when location_id = 'loc_a' then 0 else 70 end")
  await refreshSearchIndex(db)
  const input = { tokens: [], filters: {}, sort: "relevance" as const, limit: 24 }
  const a = await runSearch(db, { ...input, salesChannelIds: ["sc_a"] })
  const b = await runSearch(db, { ...input, salesChannelIds: ["sc_b"] })
  expect(a).toHaveLength(1)
  expect(a[0].in_stock).toBe(false)
  expect(b[0].in_stock).toBe(true)
  expect(await runSearch(db, { ...input, filters: { in_stock: true }, salesChannelIds: ["sc_a"] })).toEqual([])
}))

it("requires the ounce itself to satisfy a price cap", async () => withCatalog(async ({ db }) => {
  await refreshSearchIndex(db)
  const rows = await runSearch(db, { tokens: [], filters: { sizes: ["28g"], price_max: 40 }, sort: "relevance", limit: 24, salesChannelIds: ["sc_b"] })
  expect(rows).toEqual([])
}))

it("explains the relaxed size for Flower 1oz under $40 rather than claiming an exact match", async () => withCatalog(async ({ db, pg }) => {
  await pg.exec(`
    insert into product_category (id, handle, name, rank, is_active, is_internal) values ('flower', 'flower', 'Flower', 0, true, false);
    insert into product_category_product (product_id, product_category_id) values ('p', 'flower');
  `)
  const result = await smartSearch({ db, store: new MemoryStore(), limits: loadLimits({}) }, {
    q: "Flower 1oz under $40", mode: "auto", limit: 24, ip: "", salesChannelIds: ["sc_b"],
  })
  expect(result.hits).toHaveLength(1)
  expect(result.relaxed).toContain("sizes")
  expect(result.explanation).toBe("No exact match for 1 oz; showing flower under $40")
}))

it("requires one priced variant inside both ends of a range", async () => withCatalog(async ({ db }) => {
  await refreshSearchIndex(db)
  expect(await runSearch(db, { tokens: [], filters: { price_min: 30, price_max: 100 }, sort: "relevance", limit: 24, salesChannelIds: ["sc_b"] })).toEqual([])
}))

it("requires stock for the requested size and returns that size's price", async () => withCatalog(async ({ db }) => {
  await refreshSearchIndex(db)
  const input = { tokens: [], filters: { sizes: ["28g"], in_stock: true }, sort: "price_asc" as const, limit: 24 }
  expect(await runSearch(db, { ...input, salesChannelIds: ["sc_a"] })).toEqual([])
  const [ounce] = await runSearch(db, { ...input, salesChannelIds: ["sc_b"] })
  expect(Number(ounce.price_from)).toBe(120)
  expect(ounce.in_stock).toBe(true)
}))

it("reports only the requested size's availability even without an in-stock filter", async () => withCatalog(async ({ db }) => {
  await refreshSearchIndex(db)
  const [ounce] = await runSearch(db, { tokens: [], filters: { sizes: ["28g"] }, sort: "relevance", limit: 24, salesChannelIds: ["sc_a"] })
  expect(Number(ounce.price_from)).toBe(120)
  expect(ounce.in_stock).toBe(false)
}))

it("cannot borrow availability from a variant outside the requested price range", async () => withCatalog(async ({ db, pg }) => {
  await pg.exec("update product_variant set manage_inventory = false where id = 'ounce'; update inventory_level set stocked_quantity = 0")
  await refreshSearchIndex(db)
  const [cheap] = await runSearch(db, { tokens: [], filters: { price_max: 40 }, sort: "price_asc", limit: 24, salesChannelIds: ["sc_a"] })
  expect(Number(cheap.price_from)).toBe(20)
  expect(cheap.in_stock).toBe(false)
}))

it("shows the available variant's price when the cheaper variant is sold out", async () => withCatalog(async ({ db, pg }) => {
  await pg.exec("update product_variant set manage_inventory = false where id = 'ounce'; update inventory_level set stocked_quantity = 0")
  await refreshSearchIndex(db)
  const [hit] = await runSearch(db, { tokens: [], filters: {}, sort: "relevance", limit: 24, salesChannelIds: ["sc_a"] })
  expect(hit.in_stock).toBe(true)
  expect(Number(hit.price_from)).toBe(120)
}))

it("cannot borrow stock from a channel where the product is not published", async () => withCatalog(async ({ db, pg }) => {
  await pg.exec("delete from product_sales_channel where sales_channel_id = 'sc_b'")
  await pg.exec("update inventory_level set stocked_quantity = 0 where location_id = 'loc_a'")
  await refreshSearchIndex(db)
  const [row] = await runSearch(db, { tokens: [], filters: {}, sort: "relevance", limit: 24, salesChannelIds: ["sc_a", "sc_b"] })
  expect(row.in_stock).toBe(false)
}))

it("does not combine two kits' stock from different channels", async () => withCatalog(async ({ db, pg }) => {
  await pg.exec(`
    insert into inventory_item (id) values ('second');
    insert into product_variant_inventory_item (variant_id, inventory_item_id, required_quantity) values ('eighth', 'second', 1);
    insert into inventory_level (inventory_item_id, location_id, stocked_quantity, reserved_quantity) values ('second', 'loc_b', 1, 0);
    update inventory_level set stocked_quantity = 0 where inventory_item_id = 'pool' and location_id = 'loc_b';
  `)
  await refreshSearchIndex(db)
  const rows = await runSearch(db, { tokens: [], filters: { sizes: ["3.5g"], in_stock: true }, sort: "relevance", limit: 24, salesChannelIds: ["sc_a", "sc_b"] })
  expect(rows).toEqual([])
}))

it("keeps backorder and unmanaged variants available without channel inventory", async () => withCatalog(async ({ db, pg }) => {
  await pg.exec("update inventory_level set stocked_quantity = 0; update product_variant set allow_backorder = true where id = 'ounce'")
  await refreshSearchIndex(db)
  const input = { tokens: [], filters: { sizes: ["28g"], in_stock: true }, sort: "relevance" as const, limit: 24, salesChannelIds: ["sc_a"] }
  expect((await runSearch(db, input))[0].price_from).toEqual("120")
  await pg.exec("update product_variant set allow_backorder = false, manage_inventory = false where id = 'ounce'")
  await refreshSearchIndex(db)
  expect((await runSearch(db, input))[0].in_stock).toBe(true)
}))


it("requires a whole size at one location and every kit component to fit independently", async () => withCatalog(async ({ db, pg }) => {
  await pg.exec(`
    insert into stock_location (id) values ('loc_split');
    insert into sales_channel_stock_location (sales_channel_id, stock_location_id) values ('sc_a', 'loc_split');
    update inventory_level set stocked_quantity = 4 where inventory_item_id = 'pool' and location_id = 'loc_a';
    insert into inventory_level (inventory_item_id, location_id, stocked_quantity, reserved_quantity) values ('pool', 'loc_split', 3, 0);
    insert into inventory_item (id) values ('kit_part');
    insert into product_variant_inventory_item (variant_id, inventory_item_id, required_quantity) values ('eighth', 'kit_part', 2);
    insert into inventory_level (inventory_item_id, location_id, stocked_quantity, reserved_quantity) values ('kit_part', 'loc_split', 2, 0);
  `)
  const input = { tokens: [], filters: { sizes: ["3.5g"] }, sort: "relevance" as const, limit: 24, salesChannelIds: ["sc_a"] }
  const expectStock = async (available: boolean) => {
    await refreshSearchIndex(db)
    const [hit] = await runSearch(db, input)
    expect(hit.in_stock).toBe(available)
    expect(Number(hit.price_from)).toBe(20)
    expect(await runSearch(db, { ...input, filters: { ...input.filters, in_stock: true } })).toHaveLength(available ? 1 : 0)
  }
  // Four plus three pool units cannot reserve the seven-unit size at one location.
  await expectStock(false)
  await pg.exec("update inventory_level set stocked_quantity = 7 where inventory_item_id = 'pool' and location_id = 'loc_a'")
  // Each kit component may reserve at a different sufficient channel location.
  await expectStock(true)
  await pg.exec("update inventory_level set reserved_quantity = 1 where inventory_item_id = 'pool' and location_id = 'loc_a'")
  await expectStock(false)
  await pg.exec(`
    update inventory_level set reserved_quantity = 0 where inventory_item_id = 'pool' and location_id = 'loc_a';
    update inventory_level set stocked_quantity = 1 where inventory_item_id = 'kit_part';
    insert into inventory_level (inventory_item_id, location_id, stocked_quantity, reserved_quantity) values ('kit_part', 'loc_a', 1, 0);
  `)
  // A sufficient pool cannot mask a second component split across locations.
  await expectStock(false)
}))
