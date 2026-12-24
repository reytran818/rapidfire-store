import { loadRawProducts, refreshSearchIndex, resetSchemaStateForTesting, searchPricingContext } from "../index-build"
import { runSearch } from "../query"
import { catalogSqlFixture } from "./catalog-sql-fixture"

jest.setTimeout(60_000)

it("indexes Medusa's $60 unconditional override instead of the $40 base, including a refresh", async () => {
  const fixture = await catalogSqlFixture()
  resetSchemaStateForTesting()
  try {
    await fixture.pg.exec(`
      update price set amount = 40 where id = 'base_eighth';
      insert into price_list (id, type, status, rules_count) values ('override', 'override', 'active', 0);
      insert into price (id, price_set_id, amount, currency_code, rules_count, price_list_id) values ('override_price', 'ps_eighth', 60, 'usd', 0, 'override');
    `)
    for (let i = 0; i < 2; i++) {
      const [product] = await loadRawProducts(fixture.db)
      expect(Number(product.price_from)).toBe(60)
      expect(Number(product.price_to)).toBe(120)
      await refreshSearchIndex(fixture.db)
      const [hit] = await runSearch(fixture.db, { tokens: [], filters: {}, sort: "price_asc", limit: 24, salesChannelIds: ["sc_a"] })
      expect(Number(hit.price_from)).toBe(60)
    }
  } finally { await fixture.close() }
})

it.each([
  { type: "sale", amount: 10, status: "active", rules: 0, max: null, want: 10 },
  { type: "sale", amount: 60, status: "active", rules: 0, max: null, want: 20 },
  { type: "override", amount: 60, status: "draft", rules: 0, max: null, want: 20 },
  { type: "override", amount: 60, status: "active", rules: 1, max: null, want: 20 },
  { type: "override", amount: 60, status: "active", rules: 0, max: 0, want: 20 },
])("uses the quantity-one USD calculation for $type/$amount/$status/$rules/$max", async ({ type, amount, status, rules, max, want }) => {
  const fixture = await catalogSqlFixture()
  try {
    await fixture.pg.query("insert into price_list (id, type, status, rules_count) values ('list', $1, $2, $3)", [type, status, rules])
    await fixture.pg.query("insert into price (id, price_set_id, amount, currency_code, rules_count, price_list_id, max_quantity) values ('list_price', 'ps_eighth', $1, 'usd', 0, 'list', $2)", [amount, max])
    const [product] = await loadRawProducts(fixture.db)
    expect(Number(product.price_from)).toBe(want)
  } finally { await fixture.close() }
})

it("keeps the installed pricing service's selection when sale and override lists overlap", async () => {
  const fixture = await catalogSqlFixture()
  try {
    await fixture.pg.exec(`
      update price set amount = 40 where id = 'base_eighth';
      insert into price_list (id, type, status, rules_count) values ('override', 'override', 'active', 0), ('sale', 'sale', 'active', 0);
      insert into price (id, price_set_id, amount, currency_code, rules_count, price_list_id) values ('override_price', 'ps_eighth', 60, 'usd', 0, 'override'), ('sale_price', 'ps_eighth', 50, 'usd', 0, 'sale');
    `)
    const prices = await fixture.db.calculatePrices!({ id: ["ps_eighth"] }, { context: { currency_code: "usd", quantity: 1 } })
    const [product] = await loadRawProducts(fixture.db)
    expect(Number(product.price_from)).toBe(Number(prices[0].calculated_amount))
  } finally { await fixture.close() }
})

it("preserves the previous index if Medusa pricing fails during a refresh", async () => {
  const fixture = await catalogSqlFixture()
  resetSchemaStateForTesting()
  try {
    await refreshSearchIndex(fixture.db)
    fixture.db.calculatePrices = async () => { throw new Error("pricing unavailable") }
    await expect(refreshSearchIndex(fixture.db)).rejects.toThrow("pricing unavailable")
    const [hit] = await runSearch(fixture.db, { tokens: [], filters: {}, sort: "relevance", limit: 24, salesChannelIds: ["sc_a"] })
    expect(Number(hit.price_from)).toBe(20)
  } finally { await fixture.close() }
})

it("never calls a product in stock through a size with no calculated price (audit 8, finding 1)", async () => {
  const fixture = await catalogSqlFixture()
  resetSchemaStateForTesting()
  try {
    // The stocked ounce loses its USD price; the eighth (also priced) runs out at sc_a. Then the eighth loses its price set.
    await fixture.pg.exec(`
      delete from price where id = 'base_ounce';
      update inventory_level set stocked_quantity = 0 where location_id = 'loc_a';
    `)
    let [product] = await loadRawProducts(fixture.db)
    // sc_b holds 56: the ounce has stock there but no price, the eighth is priced and in stock there.
    expect(product.variants!.find((v) => v.id === "ounce")!.in_stock_channel_ids).toEqual([])
    expect(product.in_stock_sales_channel_ids).toEqual(["sc_b"])
    expect(product.in_stock).toBe(true)
    await fixture.pg.exec("delete from product_variant_price_set where variant_id = 'eighth'")
    ;[product] = await loadRawProducts(fixture.db)
    expect(product.in_stock).toBe(false)
    expect(product.in_stock_sales_channel_ids).toEqual([])
    expect(product.price_from).toBeNull()
    await refreshSearchIndex(fixture.db)
    const [hit] = await runSearch(fixture.db, { tokens: [], filters: {}, sort: "relevance", limit: 24, salesChannelIds: ["sc_b"] })
    expect(hit.in_stock).toBe(false)
    const inStock = await runSearch(fixture.db, { tokens: [], filters: { in_stock: true }, sort: "relevance", limit: 24, salesChannelIds: ["sc_b"] })
    expect(inStock).toEqual([])
  } finally { await fixture.close() }
})

// Review fix-audit8-catalog round 1, finding 3: the storefront and the catalog summary price with the "/us" region, so a
// size whose only USD price is bound to that region (a base price rule or a price list rule) is priced and in stock
// there. The index prices in that same public context, so all three agree; a price bound to another region still
// prices nothing, and a size with no price at all is never in stock.
describe("prices in the storefront's public region context", () => {
  const withRegions = `
    insert into region (id, currency_code) values ('reg_us', 'usd'), ('reg_other', 'usd');
    insert into region_country (iso_2, region_id) values ('us', 'reg_us'), ('ca', 'reg_other');
    delete from price where id = 'base_eighth';
  `

  it("prices and stocks a size whose only USD price is a base price bound to the storefront region", async () => {
    const fixture = await catalogSqlFixture()
    resetSchemaStateForTesting()
    try {
      await fixture.pg.exec(`${withRegions}
        insert into price (id, price_set_id, amount, currency_code, rules_count) values ('region_eighth', 'ps_eighth', 25, 'usd', 1);
        insert into price_rule (id, price_id, attribute, operator, value) values ('pr_1', 'region_eighth', 'region_id', 'eq', 'reg_us');
      `)
      const [product] = await loadRawProducts(fixture.db)
      const eighth = product.variants!.find((v) => v.id === "eighth")!
      expect(Number(eighth.price)).toBe(25)
      expect(eighth.in_stock_channel_ids).toEqual(["sc_a", "sc_b"])
      await refreshSearchIndex(fixture.db)
      const inStock = await runSearch(fixture.db, { tokens: [], filters: { in_stock: true }, sort: "relevance", limit: 24, salesChannelIds: ["sc_a"] })
      expect(inStock).toHaveLength(1)
      expect(Number(inStock[0].price_from)).toBe(25)
    } finally { await fixture.close() }
  })

  it("prices and stocks a size whose only USD price is in a price list bound to the storefront region", async () => {
    const fixture = await catalogSqlFixture()
    resetSchemaStateForTesting()
    try {
      await fixture.pg.exec(`${withRegions}
        insert into price_list (id, type, status, rules_count) values ('region_list', 'sale', 'active', 1);
        insert into price_list_rule (id, price_list_id, attribute, value) values ('plr_1', 'region_list', 'region_id', '["reg_us"]');
        insert into price (id, price_set_id, amount, currency_code, rules_count, price_list_id) values ('list_eighth', 'ps_eighth', 18, 'usd', 0, 'region_list');
      `)
      const [product] = await loadRawProducts(fixture.db)
      const eighth = product.variants!.find((v) => v.id === "eighth")!
      expect(Number(eighth.price)).toBe(18)
      expect(eighth.in_stock_channel_ids).toEqual(["sc_a", "sc_b"])
    } finally { await fixture.close() }
  })

  it("leaves a size priced only for another region unpriced and out of stock", async () => {
    const fixture = await catalogSqlFixture()
    resetSchemaStateForTesting()
    try {
      await fixture.pg.exec(`${withRegions}
        insert into price (id, price_set_id, amount, currency_code, rules_count) values ('other_eighth', 'ps_eighth', 25, 'usd', 1);
        insert into price_rule (id, price_id, attribute, operator, value) values ('pr_2', 'other_eighth', 'region_id', 'eq', 'reg_other');
      `)
      const [product] = await loadRawProducts(fixture.db)
      const eighth = product.variants!.find((v) => v.id === "eighth")!
      expect(eighth.price).toBeNull()
      expect(eighth.in_stock_channel_ids).toEqual([])
    } finally { await fixture.close() }
  })

  it("asks Medusa for the storefront region's context, and for USD alone when there is no such region", async () => {
    const fixture = await catalogSqlFixture()
    try {
      expect(await searchPricingContext(fixture.db)).toEqual({ currency_code: "usd", quantity: 1 })
      await fixture.pg.exec(withRegions)
      expect(await searchPricingContext(fixture.db)).toEqual({ currency_code: "usd", quantity: 1, region_id: "reg_us" })
      await fixture.pg.exec("update region_country set deleted_at = now() where region_id = 'reg_us'")
      expect(await searchPricingContext(fixture.db)).toEqual({ currency_code: "usd", quantity: 1 })
    } finally { await fixture.close() }
  })
})
