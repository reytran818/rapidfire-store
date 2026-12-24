import { summarizeCatalog, type SummaryProduct } from "../../catalog-summary/summary"
import { loadRawProducts, refreshSearchIndex, resetSchemaStateForTesting } from "../index-build"
import { runSearch } from "../query"
import { catalogSqlFixture } from "./catalog-sql-fixture"

jest.setTimeout(60_000)

// Audit 8, finding 1. The storefront twin (apps/storefront/src/lib/data/__tests__/catalog-sold-out.unit.spec.ts)
// judges the same three products for /store?view=new and the In stock filter. All surfaces must agree: only a
// product with a priced size that can be bought is available, New or in stock.
const AGREEMENT = { none: false, unpriced: false, priced: true } as const
const expected = Object.entries(AGREEMENT).filter(([, ok]) => ok).map(([id]) => id)

it("the home New count (catalog summary) agrees", () => {
  const now = Date.parse("2026-11-01T12:00:00Z")
  const mk = (id: string, variants: SummaryProduct["variants"]): SummaryProduct => ({
    id, created_at: "2026-10-31T12:00:00Z", metadata: {}, categories: [{ handle: "flower" }], strain_profile: null, variants,
  })
  const result = summarizeCatalog([
    mk("none", []),
    mk("unpriced", [{ id: "u1", manage_inventory: true, calculated_price: null }]),
    mk("priced", [{ id: "p1", manage_inventory: true, calculated_price: { calculated_amount: 20, original_amount: 20 } }]),
  ], { u1: 9, p1: 1 }, now, 30)
  expect(result.rails.find((r) => r.key === "new")).toEqual({ key: "new", count: expected.length, ids: expected })
  expect(result.categories).toEqual([{ handle: "flower", count: 3, available: expected.length }])
})

it("a search hit and the search In stock filter agree", async () => {
  const fixture = await catalogSqlFixture()
  resetSchemaStateForTesting()
  try {
    await fixture.pg.exec(`
      update product set id = 'priced', handle = 'priced', title = 'Priced' where id = 'p';
      update product_variant set product_id = 'priced';
      update product_sales_channel set product_id = 'priced';
      insert into product (id, handle, title, status) values ('none', 'none', 'None', 'published'), ('unpriced', 'unpriced', 'Unpriced', 'published');
      insert into product_sales_channel (product_id, sales_channel_id) values ('none', 'sc_a'), ('unpriced', 'sc_a');
      insert into product_variant (id, product_id, title, manage_inventory, allow_backorder) values ('u1', 'unpriced', '3.5g', true, false);
      insert into inventory_item (id) values ('upool');
      insert into product_variant_inventory_item (variant_id, inventory_item_id, required_quantity) values ('u1', 'upool', 1);
      insert into inventory_level (inventory_item_id, location_id, stocked_quantity, reserved_quantity) values ('upool', 'loc_a', 9, 0);
    `)
    const raws = await loadRawProducts(fixture.db)
    expect(Object.fromEntries(raws.map((r) => [r.id, r.in_stock]))).toEqual(AGREEMENT)
    await refreshSearchIndex(fixture.db)
    const hits = await runSearch(fixture.db, { tokens: [], filters: {}, sort: "relevance", limit: 24, salesChannelIds: ["sc_a"] })
    expect(Object.fromEntries(hits.map((h) => [h.product_id, h.in_stock]))).toEqual(AGREEMENT)
    const inStock = await runSearch(fixture.db, { tokens: [], filters: { in_stock: true }, sort: "relevance", limit: 24, salesChannelIds: ["sc_a"] })
    expect(inStock.map((h) => h.product_id)).toEqual(expected)
  } finally { await fixture.close() }
})
